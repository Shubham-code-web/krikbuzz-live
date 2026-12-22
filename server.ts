import 'dotenv/config';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express, { type Request, type Response } from 'express';
import { createServer as createViteServer } from 'vite';
import {
  closeDatabase,
  countAdmins,
  createChatMessage,
  createPrediction,
  createUser,
  getBallsSince,
  getCycleBalls,
  getFullMatchScorecard,
  getInningsSummaries,
  getLeaderboard,
  getMatchById,
  getPollState,
  getPredictionDistribution,
  getRecentChatMessages,
  getUserByEmail,
  getUserPredictions,
  incrementPollVote,
  listExternalMatches,
  listMatches,
  seedDatabase,
} from './server/db.ts';
import {
  type AuthenticatedRequest,
  hashPassword,
  isAdminClaimOpen,
  issueSessionToken,
  optionalAuth,
  requireAdmin,
  requireAuth,
  revokeSessionToken,
  syncEnvAdminAccount,
  verifyPassword,
} from './server/auth.ts';
import { answerMatchQuestion, moderateChatMessage } from './server/ai.ts';
import { computeWinProbability } from './server/aiAnalyst.ts';
import { simulateSingleBall } from './server/simulator.ts';
import { getCricketFeedSnapshot, syncCricketData } from './server/cricketSync.ts';
import { getLiveProviderStatus, startLiveProvider, stopLiveProvider } from './server/liveProvider.ts';
import { getVapidPublicKey, removeSubscription, validateAndSaveSubscription } from './server/push.ts';
import { wsHub } from './server/ws.ts';
import { isOverLocked, PREDICTION_BUCKETS } from './src/shared/cricket.ts';
import type { ExtraType, PollOption, PredictionBucket } from './src/shared/types.ts';

const PORT = Number.parseInt(process.env.PORT || '3000', 10) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Sliding-window chat rate limiter: 5 messages per 10 seconds per user
const CHAT_WINDOW_MS = 10_000;
const CHAT_MAX_MSGS = 5;
const chatRateMap = new Map<string, number[]>();

function checkChatRateLimit(userId: string): { allowed: boolean; retryAfterSec: number; remaining: number } {
  const now = Date.now();
  const prev = (chatRateMap.get(userId) || []).filter((ts) => now - ts < CHAT_WINDOW_MS);
  if (prev.length >= CHAT_MAX_MSGS) {
    const oldest = prev[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + CHAT_WINDOW_MS - now) / 1000));
    chatRateMap.set(userId, prev);
    return { allowed: false, retryAfterSec, remaining: 0 };
  }
  prev.push(now);
  chatRateMap.set(userId, prev);
  return { allowed: true, retryAfterSec: 0, remaining: CHAT_MAX_MSGS - prev.length };
}

// Simple rate limiter for /ask (20 requests / min per IP)
const askRateMap = new Map<string, number[]>();
function checkAskRateLimit(key: string): boolean {
  const now = Date.now();
  const prev = (askRateMap.get(key) || []).filter((ts) => now - ts < 60_000);
  if (prev.length >= 25) {
    askRateMap.set(key, prev);
    return false;
  }
  prev.push(now);
  askRateMap.set(key, prev);
  return true;
}

function isValidEmail(email: unknown): email is string {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

async function bootstrap() {
  seedDatabase();
  syncEnvAdminAccount();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));

  // Basic security headers for iframe-compatible SPA
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // --- Health ---
  app.get('/api/health', (_req: Request, res: Response) => {
    const provider = getLiveProviderStatus();
    res.json({
      status: 'ok',
      instanceId: process.env.INSTANCE_ID || 'single',
      provider: provider.mode,
    });
  });

  app.get('/api/provider/status', (_req: Request, res: Response) => {
    res.json(getLiveProviderStatus());
  });

  app.get('/api/cricket/matches', (_req: Request, res: Response) => {
    res.json(getCricketFeedSnapshot());
  });

  app.get('/api/cricket/upcoming', (_req: Request, res: Response) => {
    const feed = getCricketFeedSnapshot();
    res.json({
      upcoming: feed.upcoming,
      lastUpcomingSyncAt: feed.lastUpcomingSyncAt,
      configured: feed.configured,
      quotaExceeded: feed.quotaExceeded,
    });
  });

  app.post('/api/matches/sync', requireAdmin, async (_req: AuthenticatedRequest, res: Response) => {
    const result = await syncCricketData({ forceCurrent: true, forceUpcoming: true });
    const feed = getCricketFeedSnapshot();
    const statusCode = result.quotaExceeded ? 429 : 200;
    res.status(statusCode).json({
      ok: !result.quotaExceeded && (result.didSyncCurrent || result.didSyncUpcoming || result.skippedReason === 'no_api_key'),
      result,
      feed,
    });
  });

  // --- Web Push (VAPID) ---
  app.get('/api/push/public-key', (_req: Request, res: Response) => {
    res.json(getVapidPublicKey());
  });

  app.post('/api/push/subscribe', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
    const subscription = req.body?.subscription ?? req.body;
    const matchId = typeof req.body?.matchId === 'string' ? req.body.matchId.trim() : null;
    if (matchId && !getMatchById(matchId)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const result = validateAndSaveSubscription(subscription, matchId, req.user?.id ?? null);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ ok: true });
  });

  app.post('/api/push/unsubscribe', (req: Request, res: Response) => {
    const endpoint = req.body?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint.trim()) {
      res.status(400).json({ error: 'endpoint is required.' });
      return;
    }
    removeSubscription(endpoint);
    res.json({ ok: true });
  });

  // --- Auth ---
  app.get('/api/auth/status', (_req: Request, res: Response) => {
    res.json({ adminClaimOpen: isAdminClaimOpen() });
  });

  app.post('/api/auth/signup', (req: Request, res: Response) => {
    const { email, password, name } = req.body ?? {};
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid email address.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 6 || password.length > 128) {
      res.status(400).json({ error: 'Password must be at least 6 characters.' });
      return;
    }
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (cleanName.length < 2 || cleanName.length > 60) {
      res.status(400).json({ error: 'Name must be between 2 and 60 characters.' });
      return;
    }
    const existing = getUserByEmail(email);
    if (existing) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }

    // Always enforce role = 'fan' on public signup
    const passwordHash = hashPassword(password);
    const user = createUser({
      email,
      name: cleanName,
      passwordHash,
      role: 'fan',
    });
    const token = issueSessionToken(user.id);
    res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};
    if (!isValidEmail(email) || typeof password !== 'string' || password.length === 0) {
      res.status(400).json({ error: 'Email and password are required.' });
      return;
    }
    const record = getUserByEmail(email);
    if (!record || !verifyPassword(password, record.passwordHash)) {
      res.status(401).json({ error: 'Invalid email or password.' });
      return;
    }
    const token = issueSessionToken(record.id);
    const { passwordHash: _ph, ...user } = record;
    res.json({ token, user });
  });

  // One-time admin claim route when ADMIN_PASSWORD env var is unset and no admin exists yet
  app.post('/api/auth/claim-admin', (req: Request, res: Response) => {
    if (!isAdminClaimOpen()) {
      res.status(403).json({ error: 'Admin setup has already been completed.' });
      return;
    }
    const { email, password, name } = req.body ?? {};
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Please enter a valid admin email address.' });
      return;
    }
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Admin password must be at least 8 characters.' });
      return;
    }
    const cleanName = typeof name === 'string' && name.trim().length >= 2 ? name.trim() : 'Match Admin';
    if (getUserByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    if (countAdmins() > 0) {
      res.status(403).json({ error: 'Admin account already exists.' });
      return;
    }
    const user = createUser({
      email,
      name: cleanName,
      passwordHash: hashPassword(password),
      role: 'admin',
    });
    const token = issueSessionToken(user.id);
    res.status(201).json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    res.json({ user: req.user });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    if (req.tokenHash) {
      revokeSessionToken(req.tokenHash);
    }
    res.json({ ok: true });
  });

  // --- Matches ---
  app.get('/api/matches', (_req: Request, res: Response) => {
    const matches = listMatches().map((m) => {
      const full = getFullMatchScorecard(m.id);
      return {
        ...m,
        viewers: wsHub.getViewerCount(m.id),
        scorecard: full?.scorecard ?? null,
      };
    });
    // Served strictly from SQLite (joined with normalized match_innings), live first then date_time_gmt ASC
    const externalMatches = listExternalMatches();
    res.json({ matches, externalMatches });
  });

  app.get('/api/matches/:id', (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    const full = getFullMatchScorecard(matchId);
    if (!full) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const summaries = getInningsSummaries(matchId, full.match.currentCycle);
    const chat = getRecentChatMessages(matchId, 50);
    const leaderboard = getLeaderboard(matchId);
    const poll = getPollState(matchId);
    const winProbability = computeWinProbability(full.match, full.scorecard);
    res.json({
      match: full.match,
      scorecard: full.scorecard,
      winProbability,
      poll,
      inningsSummaries: summaries,
      recentBalls: full.cycleBalls.slice(-30).reverse(),
      chat,
      leaderboard,
      viewers: wsHub.getViewerCount(matchId),
      provider: getLiveProviderStatus().mode,
    });
  });

  // --- Live Match Poll ---
  app.get('/api/matches/:id/poll', (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    if (!getMatchById(matchId)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    res.json({ poll: getPollState(matchId) });
  });

  app.post('/api/matches/:id/poll/vote', (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    if (!getMatchById(matchId)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const option = req.body?.option as PollOption;
    if (option !== 'teamA' && option !== 'teamB' && option !== 'tie') {
      res.status(400).json({ error: 'option must be "teamA", "teamB", or "tie".' });
      return;
    }
    const poll = incrementPollVote(matchId, option);
    wsHub.broadcast(matchId, {
      type: 'poll:vote',
      matchId,
      poll,
    });
    res.status(201).json({ poll });
  });

  // --- Sequenced Balls & Replay ---
  app.get('/api/matches/:id/balls', (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    const match = getMatchById(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const rawSince = req.query.since;
    let sinceSeq = 0;
    if (rawSince !== undefined && rawSince !== '') {
      const parsed = Number.parseInt(String(rawSince), 10);
      if (!Number.isFinite(parsed) || parsed < 0) {
        res.status(400).json({ error: 'since query parameter must be a non-negative integer.' });
        return;
      }
      sinceSeq = parsed;
    }
    const balls = getBallsSince(matchId, sinceSeq);
    res.json({ balls });
  });

  // --- Predictions ---
  app.get('/api/matches/:id/predictions', optionalAuth, (req: AuthenticatedRequest, res: Response) => {
    const matchId = String(req.params.id);
    const full = getFullMatchScorecard(matchId);
    if (!full) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const nextTarget = full.scorecard.nextOpenOver;
    const distribution = getPredictionDistribution(
      matchId,
      full.match.currentCycle,
      nextTarget.innings,
      nextTarget.over
    );
    const myPredictions = req.user
      ? getUserPredictions(matchId, full.match.currentCycle, req.user.id)
      : [];
    res.json({
      nextOpenOver: nextTarget,
      distribution,
      predictions: myPredictions,
    });
  });

  app.post('/api/matches/:id/predictions', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const matchId = String(req.params.id);
    const full = getFullMatchScorecard(matchId);
    if (!full) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const { innings, over, bucket } = req.body ?? {};
    const innNum = Number(innings);
    const overNum = Number(over);

    if (!Number.isInteger(innNum) || (innNum !== 1 && innNum !== 2)) {
      res.status(400).json({ error: 'innings must be 1 or 2.' });
      return;
    }
    if (!Number.isInteger(overNum) || overNum < 1 || overNum > full.match.totalOvers) {
      res.status(400).json({ error: `over must be an integer between 1 and ${full.match.totalOvers}.` });
      return;
    }
    if (typeof bucket !== 'string' || !PREDICTION_BUCKETS.includes(bucket as PredictionBucket)) {
      res.status(400).json({ error: 'bucket must be one of "0-5", "6-10", or "11+".' });
      return;
    }

    const lockCheck = isOverLocked(full.cycleBalls, innNum, overNum, full.match.totalOvers);
    if (lockCheck.locked) {
      res.status(409).json({ error: lockCheck.reason || 'Over is already locked.' });
      return;
    }

    try {
      const prediction = createPrediction({
        matchId,
        cycle: full.match.currentCycle,
        userId: req.user!.id,
        innings: innNum,
        over: overNum,
        bucket: bucket as PredictionBucket,
      });
      const distribution = getPredictionDistribution(
        matchId,
        full.match.currentCycle,
        innNum,
        overNum
      );
      res.status(201).json({ prediction, distribution });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE constraint')) {
        res.status(409).json({ error: `You already submitted a prediction for Innings ${innNum}, Over ${overNum}.` });
        return;
      }
      throw err;
    }
  });

  // --- Leaderboard ---
  app.get('/api/matches/:id/leaderboard', (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    if (!getMatchById(matchId)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    res.json({ leaderboard: getLeaderboard(matchId) });
  });

  // --- Fan Chat (Rate Limit + AI Moderation) ---
  app.get('/api/matches/:id/chat', (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    if (!getMatchById(matchId)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    res.json({ messages: getRecentChatMessages(matchId, 60) });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const matchId = String(req.params.id);
    if (!getMatchById(matchId)) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const rawText = req.body?.text;
    if (typeof rawText !== 'string' || rawText.trim().length === 0) {
      res.status(400).json({ error: 'Message text cannot be empty.' });
      return;
    }
    const text = rawText.trim();
    if (text.length > 400) {
      res.status(400).json({ error: 'Message must be 400 characters or fewer.' });
      return;
    }

    // 1. Sliding window rate limit (5 messages per 10 seconds)
    const rate = checkChatRateLimit(req.user!.id);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: `Slow down — limit is 5 messages every 10 seconds. Try again in ${rate.retryAfterSec}s.`,
        retryAfterSec: rate.retryAfterSec,
      });
      return;
    }

    // 2. AI + pattern moderation -> HTTP 422 on abusive content
    const moderation = await moderateChatMessage(text);
    if (!moderation.allowed) {
      res.status(422).json({
        error: moderation.reason || 'Message blocked by moderation.',
        moderated: true,
      });
      return;
    }

    const message = createChatMessage({
      matchId,
      userId: req.user!.id,
      userName: req.user!.name,
      userRole: req.user!.role,
      text,
    });

    wsHub.broadcast(matchId, {
      type: 'chat:message',
      matchId,
      message,
    });

    res.status(201).json({ message, remainingInWindow: rate.remaining });
  });

  // --- Ask the Match (Grounded AI Q&A) ---
  app.post('/api/matches/:id/ask', async (req: Request, res: Response) => {
    const matchId = String(req.params.id);
    const full = getFullMatchScorecard(matchId);
    if (!full) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }
    const rawQuestion = req.body?.question;
    if (typeof rawQuestion !== 'string' || rawQuestion.trim().length < 2) {
      res.status(400).json({ error: 'Please ask a valid question about the match.' });
      return;
    }
    const question = rawQuestion.trim().slice(0, 300);

    const clientIp = req.ip || 'unknown';
    if (!checkAskRateLimit(clientIp)) {
      res.status(429).json({ error: 'Too many questions. Please wait a minute and try again.' });
      return;
    }

    try {
      const result = await answerMatchQuestion(question, full.match, full.scorecard, full.cycleBalls);
      res.json({
        answer: result.answer,
        grounded: result.grounded,
        matchId,
        asOfSeq: full.scorecard.latestSeq,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to answer question right now.';
      res.status(503).json({ error: message });
    }
  });

  // --- Admin-only Simulate Ball ---
  app.post('/api/matches/:id/simulate', requireAdmin, (req: AuthenticatedRequest, res: Response) => {
    const matchId = String(req.params.id);
    const match = getMatchById(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found.' });
      return;
    }

    const body = req.body ?? {};
    const validExtras: ExtraType[] = ['none', 'wide', 'noball', 'bye', 'legbye'];
    const override = {
      runs: typeof body.runs === 'number' && Number.isFinite(body.runs) ? Math.max(0, Math.min(7, Math.floor(body.runs))) : undefined,
      batRuns: typeof body.batRuns === 'number' && Number.isFinite(body.batRuns) ? Math.max(0, Math.min(6, Math.floor(body.batRuns))) : undefined,
      extra: typeof body.extra === 'string' && validExtras.includes(body.extra as ExtraType) ? (body.extra as ExtraType) : undefined,
      wicket: typeof body.wicket === 'boolean' ? body.wicket : undefined,
      wicketType: typeof body.wicketType === 'string' ? body.wicketType.trim().slice(0, 40) : undefined,
      batter: typeof body.batter === 'string' ? body.batter.trim().slice(0, 60) : undefined,
      bowler: typeof body.bowler === 'string' ? body.bowler.trim().slice(0, 60) : undefined,
    };

    const result = simulateSingleBall(matchId, override);
    if (!result) {
      res.status(409).json({ error: 'Match is already completed.' });
      return;
    }

    res.status(201).json({
      ball: result.ball,
      scorecard: result.scorecard,
      overCompleted: result.overCompleted ?? null,
    });
  });

  // --- Static assets & Vite Dev Middleware ---
  const server = http.createServer(app);
  wsHub.attach(server);

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir, { index: false }));
    // Ensure PWA files resolve cleanly from dist root
    app.use((req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/ws') {
        next();
        return;
      }
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        next();
      }
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Krikbuzz Live server listening on http://0.0.0.0:${PORT}`);
    startLiveProvider();
  });

  const shutdown = () => {
    stopLiveProvider();
    wsHub.close();
    server.close(() => {
      closeDatabase();
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabase();
      process.exit(0);
    }, 1500).unref?.();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

bootstrap().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
