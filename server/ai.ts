import { GoogleGenAI } from '@google/genai';
import type { Ball, InningsScorecard, Match, Scorecard } from '../src/shared/types.ts';
import { buildFallbackCommentary, buildMatchContextForAI } from '../src/shared/cricket.ts';

const PRIMARY_MODEL = 'gemini-helium';
const FAST_MODEL = 'gemini-3.5-flash-lite';

// Respect upstream rate limits: track short cooldown when 429 occurs,
// and throttle background commentary so user-initiated Ask/Moderation keep headroom.
let geminiCooldownUntil = 0;
let lastCommentaryCallAt = 0;
const COMMENTARY_MIN_GAP_MS = 18_000;

function getClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

function isRateLimitedError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED') || msg.includes('Rate limit');
}

function noteRateLimitIfNeeded(err: unknown): void {
  if (isRateLimitedError(err)) {
    geminiCooldownUntil = Date.now() + 25_000;
  }
}

const ABUSIVE_PATTERNS: RegExp[] = [
  /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|dickhead\w*|motherfucker\w*|cunt\w*|whore\w*|slut\w*|moron\w*|idiot\w*)\b/i,
  /\b(nigger\w*|nigga\w*|faggot\w*|retard\w*|kike\w*|spic\w*|chink\w*|paki\w*)\b/i,
  /\b(kill\s+yourself|kys|go\s+die|i\s+will\s+kill\s+you|death\s+threat|die\s+loser)\b/i,
  /\b(madarchod\w*|behenchod\w*|bhosdike\w*|chutiya\w*|gaandu\w*|harami\w*|randi\w*)\b/i,
  /\b(trash\s+scum|piece\s+of\s+shit)\b/i,
];

function quickModerationCheck(text: string): { allowed: boolean; reason: string } | null {
  for (const rx of ABUSIVE_PATTERNS) {
    if (rx.test(text)) {
      return {
        allowed: false,
        reason: 'Message contains abusive or offensive language.',
      };
    }
  }
  return null;
}

export async function generateBallCommentary(
  ball: Ball,
  scorecard: Scorecard
): Promise<{ commentary: string; source: 'gemini' | 'fallback' }> {
  const ai = getClient();
  const fallback = buildFallbackCommentary(ball, scorecard);
  if (!ai) {
    return { commentary: fallback, source: 'fallback' };
  }

  // Prioritize big moments (wickets, 6s, 4s) and respect cooldown so Ask the Match keeps API headroom
  const now = Date.now();
  const isHighlight = ball.wicket || ball.batRuns >= 4;
  if (now < geminiCooldownUntil || (!isHighlight && now - lastCommentaryCallAt < COMMENTARY_MIN_GAP_MS)) {
    return { commentary: fallback, source: 'fallback' };
  }
  if (now - lastCommentaryCallAt < 10_000) {
    return { commentary: fallback, source: 'fallback' };
  }
  lastCommentaryCallAt = now;

  const inn = scorecard.innings.find((i) => i.innings === ball.innings);
  const ballFact = {
    over: `${ball.over - 1}.${ball.ballInOver}`,
    innings: ball.innings,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runs: ball.runs,
    batRuns: ball.batRuns,
    extra: ball.extra,
    extraRuns: ball.extraRuns,
    wicket: ball.wicket,
    wicketType: ball.wicketType,
    dismissedBatter: ball.dismissedBatter,
    teamScore: inn ? `${inn.battingTeam} ${inn.runs}/${inn.wickets} (${inn.overs} ov)` : null,
  };

  let timer: NodeJS.Timeout | undefined;
  try {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: FAST_MODEL,
        input: `Write exactly one crisp TV broadcast cricket commentary sentence for this delivery using ONLY these facts:\n${JSON.stringify(ballFact)}`,
        system_instruction:
          'You are a crisp international cricket commentator. Output strictly ONE lively sentence (max 22 words). Use ONLY numbers, names, and outcomes present in the JSON. Never invent fielding positions, speeds, or records not stated. No markdown, no quotes, no emojis.',
        generation_config: { thinking_level: 'minimal' },
        store: false,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Commentary timeout')), 3500);
      }),
    ]);

    const text = interaction.output_text?.trim().replace(/\s+/g, ' ');
    if (text && text.length >= 8 && text.length <= 240) {
      return { commentary: text, source: 'gemini' };
    }
    return { commentary: fallback, source: 'fallback' };
  } catch (err) {
    noteRateLimitIfNeeded(err);
    return { commentary: fallback, source: 'fallback' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function moderateChatMessage(
  text: string
): Promise<{ allowed: boolean; reason: string }> {
  // Always run deterministic abuse/slur/threat guard synchronously (<0.1ms)
  const quickHit = quickModerationCheck(text);
  if (quickHit) return quickHit;

  const ai = getClient();
  if (!ai || Date.now() < geminiCooldownUntil) {
    return { allowed: true, reason: 'ok' };
  }

  let timer: NodeJS.Timeout | undefined;
  try {
    const interaction = await Promise.race([
      ai.interactions.create({
        model: FAST_MODEL,
        input: `Moderate this live cricket fan chat message:\n"${text.replace(/"/g, '\\"')}"`,
        system_instruction:
          'You moderate a live sports fan chat. Allow friendly banter, team cheers, cricket criticism, and excitement (e.g., "Boom! What a six!", "Nice shot 1!"). Block harassment, profanity, slurs, hate speech, threats, sexual content, or personal attacks against fans/players. Respond ONLY in JSON with boolean `allowed` and short string `reason`.',
        generation_config: { thinking_level: 'minimal' },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              allowed: { type: 'boolean' },
              reason: { type: 'string' },
            },
            required: ['allowed', 'reason'],
          },
        },
        store: false,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Moderation timeout')), 1500);
      }),
    ]);

    const raw = interaction.output_text?.trim();
    if (!raw) return { allowed: true, reason: 'ok' };
    const parsed = JSON.parse(raw) as { allowed?: boolean; reason?: string };
    return {
      allowed: parsed.allowed !== false,
      reason:
        typeof parsed.reason === 'string' && parsed.reason.trim().length > 0
          ? parsed.reason.trim()
          : parsed.allowed === false
            ? 'Blocked by chat moderation policy.'
            : 'ok',
    };
  } catch (err) {
    noteRateLimitIfNeeded(err);
    return { allowed: true, reason: 'ok' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function answerMatchQuestion(
  question: string,
  match: Match,
  scorecard: Scorecard,
  cycleBalls: Ball[]
): Promise<{ answer: string; grounded: boolean }> {
  const ai = getClient();
  const context = buildMatchContextForAI(match, scorecard, cycleBalls);

  if (!ai) {
    throw new Error('Gemini API key is not configured on the server.');
  }

  // Try fast lite model first so Ask the Match stays snappy even under heavy free-tier load
  const modelsToTry = [FAST_MODEL, PRIMARY_MODEL];
  let lastError: unknown;

  for (const model of modelsToTry) {
    try {
      const interaction = await ai.interactions.create({
        model,
        input: `MATCH_DATA (sole source of truth):\n${JSON.stringify(context)}\n\nFAN QUESTION: ${question}`,
        system_instruction:
          'You are Krikbuzz Live Match Analyst. Answer the fan question strictly and exclusively using MATCH_DATA provided above. Rules: (1) NEVER invent, estimate, or guess any statistic, score, name, weather, ticket price, historical record, or future result. (2) If the question cannot be answered from MATCH_DATA, clearly say: "I cannot answer that from the current match data." and optionally mention what IS available (e.g., current score, top scorer, bowling figures). (3) Keep answers concise, crisp, and direct (1-3 short sentences). Cite exact figures from MATCH_DATA.',
        generation_config: { thinking_level: 'low' },
        store: false,
      });

      const answer = interaction.output_text?.trim();
      if (answer) {
        return { answer, grounded: true };
      }
    } catch (err) {
      lastError = err;
      noteRateLimitIfNeeded(err);
      if (!isRateLimitedError(err)) {
        break;
      }
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Unable to answer question right now.');
}

export async function generateInningsSummary(
  match: Match,
  innings: InningsScorecard
): Promise<{ headline: string; highlights: string[] }> {
  const topBatter = [...innings.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
  const topBowler = [...innings.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];

  const fallbackHeadline = `${innings.battingTeam} posted ${innings.runs}/${innings.wickets} in ${innings.overs} overs`;
  const fallbackHighlights = [
    topBatter
      ? `${topBatter.name} led the batting with ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
      : `${innings.battingTeam} batted at a run rate of ${innings.runRate.toFixed(2)}.`,
    topBowler
      ? `${topBowler.name} was the pick of the bowlers with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs.`
      : `${innings.bowlingTeam} conceded ${innings.extras.total} extras in the innings.`,
    innings.fallOfWickets.length > 0
      ? `${innings.fallOfWickets.length} wicket${innings.fallOfWickets.length === 1 ? '' : 's'} fell across the innings, with the latest at ${innings.fallOfWickets[innings.fallOfWickets.length - 1].runs}/${innings.fallOfWickets[innings.fallOfWickets.length - 1].wicketNumber}.`
      : `${innings.battingTeam} finished unbeaten with all 10 wickets intact.`,
  ];

  const ai = getClient();
  if (!ai || Date.now() < geminiCooldownUntil) {
    return { headline: fallbackHeadline, highlights: fallbackHighlights };
  }

  const inningsData = {
    matchTitle: match.title,
    innings: innings.innings,
    battingTeam: innings.battingTeam,
    bowlingTeam: innings.bowlingTeam,
    score: `${innings.runs}/${innings.wickets}`,
    overs: innings.overs,
    runRate: innings.runRate,
    extras: innings.extras.total,
    batters: innings.batters.map((b) => ({
      name: b.name,
      runs: b.runs,
      balls: b.balls,
      fours: b.fours,
      sixes: b.sixes,
    })),
    bowlers: innings.bowlers.map((bw) => ({
      name: bw.name,
      overs: bw.overs,
      runs: bw.runs,
      wickets: bw.wickets,
    })),
    fallOfWickets: innings.fallOfWickets,
  };

  try {
    const interaction = await ai.interactions.create({
      model: FAST_MODEL,
      input: `Create a concise innings summary with a headline and exactly 3 factual highlights from:\n${JSON.stringify(inningsData)}`,
      system_instruction:
        'You summarize a completed cricket innings strictly using the provided JSON. Never invent stats. Return JSON with `headline` (max 12 words) and `highlights` (array of exactly 3 crisp sentences).',
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            headline: { type: 'string' },
            highlights: {
              type: 'array',
              items: { type: 'string' },
              minItems: 3,
              maxItems: 3,
            },
          },
          required: ['headline', 'highlights'],
        },
      },
      store: false,
    });

    const raw = interaction.output_text?.trim();
    if (!raw) return { headline: fallbackHeadline, highlights: fallbackHighlights };
    const parsed = JSON.parse(raw) as { headline?: string; highlights?: string[] };
    if (
      typeof parsed.headline === 'string' &&
      Array.isArray(parsed.highlights) &&
      parsed.highlights.length === 3
    ) {
      return { headline: parsed.headline.trim(), highlights: parsed.highlights.map((h) => String(h).trim()) };
    }
    return { headline: fallbackHeadline, highlights: fallbackHighlights };
  } catch (err) {
    noteRateLimitIfNeeded(err);
    return { headline: fallbackHeadline, highlights: fallbackHighlights };
  }
}
