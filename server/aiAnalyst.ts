import { GoogleGenAI } from '@google/genai';
import type { Ball, Match, Scorecard, WinProbability } from '../src/shared/types.ts';
import { buildFallbackCommentary } from '../src/shared/cricket.ts';

const MODEL = 'gemini-3.5-flash-lite';
const MIN_AI_INTERVAL_MS = 12_000;
const COOLDOWN_MS = 30_000;

let cooldownUntil = 0;
let lastAiCallAt = 0;

function getClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Rate limit');
}

function clampPct(value: number): number {
  return Math.max(2, Math.min(98, Math.round(value)));
}

/**
 * Deterministic cricket win-probability formula used immediately on every ball
 * and as a safe fallback whenever GEMINI_API_KEY is unset or rate-limited.
 */
export function computeWinProbability(match: Match, scorecard: Scorecard): WinProbability {
  const now = new Date().toISOString();
  const teamACode = match.teamA.code;
  const teamBCode = match.teamB.code;

  if (scorecard.status === 'completed' && scorecard.resultText) {
    if (scorecard.resultText.includes(match.teamA.name)) {
      return { teamACode, teamBCode, teamA: 100, teamB: 0, source: 'formula', updatedAt: now };
    }
    if (scorecard.resultText.includes(match.teamB.name)) {
      return { teamACode, teamBCode, teamA: 0, teamB: 100, source: 'formula', updatedAt: now };
    }
    return { teamACode, teamBCode, teamA: 50, teamB: 50, source: 'formula', updatedAt: now };
  }

  const inn1 = scorecard.innings.find((i) => i.innings === 1);
  const inn2 = scorecard.innings.find((i) => i.innings === 2);

  // Innings 1: compare current pace & wickets preserved against a par T20 rate (8.5 rpo)
  if (!inn2 || scorecard.currentInnings === 1) {
    if (!inn1 || inn1.legalBalls === 0) {
      return { teamACode, teamBCode, teamA: 50, teamB: 50, source: 'formula', updatedAt: now };
    }
    const parRate = 8.4;
    const rateDelta = inn1.runRate - parRate;
    const oversProgress = inn1.legalBalls / (match.totalOvers * 6);
    const expectedWickets = oversProgress * 6.5;
    const wicketDelta = expectedWickets - inn1.wickets; // positive = Team A ahead
    const teamA = clampPct(50 + rateDelta * 4.5 + wicketDelta * 6.5);
    return { teamACode, teamBCode, teamA, teamB: 100 - teamA, source: 'formula', updatedAt: now };
  }

  // Innings 2: chase model combining required run rate, balls remaining, and wickets in hand
  if (scorecard.target === null || scorecard.runsNeeded === null || scorecard.ballsRemaining === null) {
    return { teamACode, teamBCode, teamA: 50, teamB: 50, source: 'formula', updatedAt: now };
  }

  if (scorecard.runsNeeded <= 0) {
    return { teamACode, teamBCode, teamA: 0, teamB: 100, source: 'formula', updatedAt: now };
  }
  if (scorecard.ballsRemaining <= 0 || inn2.wickets >= 10) {
    return { teamACode, teamBCode, teamA: 100, teamB: 0, source: 'formula', updatedAt: now };
  }

  const rrr = (scorecard.runsNeeded / scorecard.ballsRemaining) * 6;
  const wicketsInHand = 10 - inn2.wickets;
  const baseChaseProb = 50 + (8.6 - rrr) * 6.5 + (wicketsInHand - 5) * 6.2;
  const teamB = clampPct(baseChaseProb);
  return {
    teamACode,
    teamBCode,
    teamA: 100 - teamB,
    teamB,
    source: 'formula',
    updatedAt: now,
  };
}

export interface DeliveryAnalysis {
  commentary: string;
  commentarySource: 'gemini' | 'fallback';
  winProbability: WinProbability;
}

/**
 * Generates exciting Cricbuzz-style commentary + updated live Win Probability for a delivery.
 * Falls back seamlessly to rule-based commentary and formula probability when Gemini is absent,
 * throttled, or errors.
 */
export async function analyzeDelivery(
  match: Match,
  ball: Ball,
  scorecard: Scorecard
): Promise<DeliveryAnalysis> {
  const fallbackCommentary = buildFallbackCommentary(ball, scorecard);
  const formulaProb = computeWinProbability(match, scorecard);

  const ai = getClient();
  const now = Date.now();
  const isHighlight = ball.wicket || ball.batRuns >= 4;

  if (
    !ai ||
    now < cooldownUntil ||
    (!isHighlight && now - lastAiCallAt < MIN_AI_INTERVAL_MS * 1.5) ||
    now - lastAiCallAt < MIN_AI_INTERVAL_MS
  ) {
    return {
      commentary: fallbackCommentary,
      commentarySource: 'fallback',
      winProbability: formulaProb,
    };
  }

  lastAiCallAt = now;
  const inn = scorecard.innings.find((i) => i.innings === ball.innings);
  const facts = {
    teamA: match.teamA.code,
    teamB: match.teamB.code,
    innings: ball.innings,
    over: `${ball.over - 1}.${ball.ballInOver}`,
    batter: ball.batter,
    bowler: ball.bowler,
    runs: ball.runs,
    batRuns: ball.batRuns,
    extra: ball.extra,
    wicket: ball.wicket,
    wicketType: ball.wicketType,
    score: inn ? `${inn.battingCode} ${inn.runs}/${inn.wickets} (${inn.overs}/${match.totalOvers} ov)` : null,
    target: scorecard.target,
    runsNeeded: scorecard.runsNeeded,
    ballsRemaining: scorecard.ballsRemaining,
    formulaTeamAWinPct: formulaProb.teamA,
  };

  let timer: NodeJS.Timeout | undefined;
  try {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: MODEL,
        input: `Analyze this delivery and return JSON with exciting 1-line Cricbuzz-style commentary plus teamAWinPct (integer 2..98):\n${JSON.stringify(facts)}`,
        system_instruction:
          'You are a lively cricket broadcaster and win-probability analyst. Use ONLY facts present in the JSON. Never invent speeds, fielding locations, or records. Output JSON with `commentary` (max 22 words, punchy TV style, no emojis/markdown) and `teamAWinPct` (integer 2..98 close to formulaTeamAWinPct adjusted by match momentum).',
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              commentary: { type: 'string' },
              teamAWinPct: { type: 'integer' },
            },
            required: ['commentary', 'teamAWinPct'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI Analyst timeout')), 3500);
      }),
    ]);

    const raw = interaction.output_text?.trim();
    if (!raw) {
      return {
        commentary: fallbackCommentary,
        commentarySource: 'fallback',
        winProbability: formulaProb,
      };
    }

    const parsed = JSON.parse(raw) as { commentary?: unknown; teamAWinPct?: unknown };
    const commentary =
      typeof parsed.commentary === 'string' && parsed.commentary.trim().length >= 8
        ? parsed.commentary.trim().replace(/\s+/g, ' ').slice(0, 240)
        : fallbackCommentary;

    const rawPct = typeof parsed.teamAWinPct === 'number' && Number.isFinite(parsed.teamAWinPct)
      ? clampPct(parsed.teamAWinPct)
      : formulaProb.teamA;

    // Keep AI win probability anchored cleanly within +/-18 pts of formula for realism
    const anchoredTeamA = clampPct(Math.max(formulaProb.teamA - 18, Math.min(formulaProb.teamA + 18, rawPct)));

    return {
      commentary,
      commentarySource: commentary === fallbackCommentary ? 'fallback' : 'gemini',
      winProbability: {
        teamACode: match.teamA.code,
        teamBCode: match.teamB.code,
        teamA: anchoredTeamA,
        teamB: 100 - anchoredTeamA,
        source: 'gemini',
        updatedAt: new Date().toISOString(),
      },
    };
  } catch (err) {
    if (isRateLimitError(err)) {
      cooldownUntil = Date.now() + COOLDOWN_MS;
    }
    return {
      commentary: fallbackCommentary,
      commentarySource: 'fallback',
      winProbability: formulaProb,
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
