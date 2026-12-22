import {
  bumpMatchCycle,
  getCycleBalls,
  getFullMatchScorecard,
  getLeaderboard,
  getMatchById,
  insertBall,
  saveInningsSummary,
  scorePredictionsForOver,
  updateBallCommentary,
  updateMatchStatus,
} from './db.ts';
import { generateInningsSummary } from './ai.ts';
import { analyzeDelivery, computeWinProbability } from './aiAnalyst.ts';
import { sendWicketPush } from './push.ts';
import { wsHub } from './ws.ts';
import { buildFallbackCommentary, computeScorecard, generateNextDelivery } from '../src/shared/cricket.ts';
import type { Ball, ExtraType, Scorecard } from '../src/shared/types.ts';

export interface SimulateOverride {
  runs?: number;
  batRuns?: number;
  extra?: ExtraType;
  wicket?: boolean;
  wicketType?: string;
  batter?: string;
  bowler?: string;
}

export interface StepResult {
  ball: Ball;
  scorecard: Scorecard;
  resetCycle?: boolean;
  overCompleted?: { innings: number; over: number; runs: number; scoredCount: number };
}

export function simulateSingleBall(matchId: string, override?: SimulateOverride): StepResult | null {
  const match = getMatchById(matchId);
  if (!match) return null;

  let currentCycle = match.currentCycle;
  let cycleBalls = getCycleBalls(matchId, currentCycle);
  let delivery = generateNextDelivery(match, cycleBalls, override);
  let resetCycle = false;

  if (delivery.shouldResetCycle) {
    if (match.isDemo) {
      // Loop demo match forever while keeping `seq` strictly monotonically increasing!
      currentCycle = bumpMatchCycle(matchId);
      cycleBalls = [];
      resetCycle = true;
      const freshMatch = getMatchById(matchId)!;
      delivery = generateNextDelivery(freshMatch, cycleBalls, override);
      const freshCard = computeScorecard(freshMatch, []);
      wsHub.broadcast(matchId, {
        type: 'cycle_reset',
        matchId,
        cycle: currentCycle,
        scorecard: freshCard,
      });
    } else {
      return null;
    }
  }

  const prevScorecard = computeScorecard(
    { ...match, currentCycle },
    cycleBalls
  );
  const prevInnComplete = prevScorecard.innings.find((i) => i.innings === delivery.innings)?.complete ?? false;

  // Insert ball immediately with fast placeholder commentary (never block live fan-out on LLM!)
  const tentativeBall = insertBall({
    matchId,
    cycle: currentCycle,
    innings: delivery.innings,
    over: delivery.over,
    ballInOver: delivery.ballInOver,
    legal: delivery.legal,
    runs: delivery.runs,
    batRuns: delivery.batRuns,
    extraRuns: delivery.extraRuns,
    extra: delivery.extra,
    wicket: delivery.wicket,
    wicketType: delivery.wicketType,
    dismissedBatter: delivery.dismissedBatter,
    batter: delivery.batter,
    nonStriker: delivery.nonStriker,
    bowler: delivery.bowler,
    commentary: null,
    commentarySource: null,
  });

  const updatedCycleBalls = [...cycleBalls, tentativeBall];
  const updatedMatch = getMatchById(matchId)!;
  const scorecard = computeScorecard(updatedMatch, updatedCycleBalls);

  // Immediately broadcast fast fallback line? Leave null first so UI shows crisp commentary streaming in,
  // OR include quick baseline so API consumers immediately see readable commentary and upgrade via WS event.
  const immediateText = buildFallbackCommentary(tentativeBall, scorecard);
  updateBallCommentary(matchId, tentativeBall.seq, immediateText, 'fallback');
  const ball: Ball = {
    ...tentativeBall,
    commentary: immediateText,
    commentarySource: 'fallback',
  };

  if (scorecard.status === 'completed' && !match.isDemo) {
    updateMatchStatus(matchId, 'completed');
  }

  // Fan out ball, scorecard, and formula win probability to all connected WebSocket clients in <1ms!
  const initialWinProb = computeWinProbability(updatedMatch, scorecard);
  wsHub.broadcast(matchId, wsHub.formatBallMessage(ball));
  wsHub.broadcast(matchId, {
    type: 'scorecard',
    matchId,
    scorecard,
  });
  wsHub.broadcast(matchId, {
    type: 'win_probability',
    matchId,
    winProbability: initialWinProb,
  });

  // Check if an over just completed (6 legal balls) -> score predictions & push leaderboard
  let overCompleted: StepResult['overCompleted'];
  const innCard = scorecard.innings.find((i) => i.innings === ball.innings);
  const ovSummary = innCard?.overSummaries.find((o) => o.over === ball.over);
  if (ball.legal && ovSummary && ovSummary.complete) {
    const { scoredCount, actualBucket } = scorePredictionsForOver(
      matchId,
      currentCycle,
      ball.innings,
      ball.over,
      ovSummary.runs
    );
    overCompleted = {
      innings: ball.innings,
      over: ball.over,
      runs: ovSummary.runs,
      scoredCount,
    };
    wsHub.broadcast(matchId, {
      type: 'prediction_scored',
      matchId,
      innings: ball.innings,
      over: ball.over,
      actualRuns: ovSummary.runs,
      actualBucket,
    });
    if (scoredCount > 0) {
      wsHub.broadcast(matchId, {
        type: 'leaderboard',
        matchId,
        leaderboard: getLeaderboard(matchId),
      });
    }
  }

  // Async Web Push notification for wickets (reaches closed tabs/PWAs via VAPID)
  if (ball.wicket) {
    void sendWicketPush(updatedMatch, ball, scorecard).catch(() => {});
  }

  // Async non-blocking AI Analyst: commentary + live win probability
  void analyzeDelivery(updatedMatch, ball, scorecard)
    .then((res) => {
      if (res.commentarySource === 'gemini') {
        updateBallCommentary(matchId, ball.seq, res.commentary, 'gemini');
        wsHub.broadcast(matchId, {
          type: 'commentary',
          matchId,
          seq: ball.seq,
          commentary: res.commentary,
          commentarySource: 'gemini',
        });
      }
      if (res.winProbability.source === 'gemini') {
        wsHub.broadcast(matchId, {
          type: 'win_probability',
          matchId,
          winProbability: res.winProbability,
        });
      }
    })
    .catch(() => {});

  // Async G2 Innings Summary with 3 highlights when an innings concludes
  if (!prevInnComplete && innCard && innCard.complete) {
    void generateInningsSummary(updatedMatch, innCard)
      .then((res) => {
        const saved = saveInningsSummary({
          matchId,
          cycle: currentCycle,
          innings: innCard.innings,
          headline: res.headline,
          highlights: res.highlights,
        });
        wsHub.broadcast(matchId, {
          type: 'innings_summary',
          matchId,
          summary: saved,
        });
      })
      .catch(() => {});
  }

  return { ball, scorecard, resetCycle, overCompleted };
}

let demoInterval: NodeJS.Timeout | null = null;
let demoHoldUntil = 0;

export function startDemoSimulator(): void {
  if (demoInterval) return;
  if (process.env.DEMO_SIMULATOR === 'false') {
    console.log('Demo simulator disabled on this instance (DEMO_SIMULATOR=false).');
    return;
  }
  const intervalMs = Math.max(
    1000,
    Math.min(3000, Number.parseInt(process.env.DEMO_BALL_INTERVAL_MS || '2800', 10) || 2800)
  );

  demoInterval = setInterval(() => {
    try {
      if (Date.now() < demoHoldUntil) return;
      const full = getFullMatchScorecard('demo');
      if (!full) return;
      const lastResult = simulateSingleBall('demo');
      if (lastResult?.scorecard.status === 'completed') {
        // Brief pause after match finishes before looping back to Innings 1
        demoHoldUntil = Date.now() + 8000;
      }
    } catch (err) {
      console.error('Demo simulator tick error:', err);
    }
  }, intervalMs);

  demoInterval.unref?.();
}

export function stopDemoSimulator(): void {
  if (demoInterval) {
    clearInterval(demoInterval);
    demoInterval = null;
  }
}
