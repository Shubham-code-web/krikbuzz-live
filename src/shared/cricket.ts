import type {
  Ball,
  BatterStats,
  BowlerStats,
  ExtraType,
  FallOfWicket,
  InningsScorecard,
  Match,
  OverSummary,
  PredictionBucket,
  Scorecard,
} from './types.ts';

export const PREDICTION_BUCKETS: PredictionBucket[] = ['0-5', '6-10', '11+'];

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const rem = safeBalls % 6;
  return `${completedOvers}.${rem}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs / legalBalls) * 6).toFixed(2));
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(
  predicted: PredictionBucket,
  actualRuns: number
): { points: number; actualBucket: PredictionBucket; outcome: 'exact' | 'adjacent' | 'miss' } {
  const actualBucket = getBucketForRuns(actualRuns);
  const pIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const aIdx = PREDICTION_BUCKETS.indexOf(actualBucket);
  const diff = Math.abs(pIdx - aIdx);

  if (diff === 0) {
    return { points: 10, actualBucket, outcome: 'exact' };
  }
  if (diff === 1) {
    return { points: 3, actualBucket, outcome: 'adjacent' };
  }
  return { points: 0, actualBucket, outcome: 'miss' };
}

export function formatBallLabel(ball: Pick<Ball, 'runs' | 'batRuns' | 'extraRuns' | 'extra' | 'wicket'>): string {
  if (ball.wicket) {
    return ball.extra === 'wide' ? 'W+Wd' : ball.extra === 'noball' ? 'W+Nb' : 'W';
  }
  if (ball.extra === 'wide') {
    return ball.runs > 1 ? `${ball.runs}Wd` : 'Wd';
  }
  if (ball.extra === 'noball') {
    return ball.runs > 1 ? `${ball.runs}Nb` : 'Nb';
  }
  if (ball.extra === 'bye') {
    return `${ball.runs}B`;
  }
  if (ball.extra === 'legbye') {
    return `${ball.runs}Lb`;
  }
  return String(ball.runs);
}

/**
 * Returns true if the specified 1-indexed over in `innings` has already started or completed.
 * Predictions must be submitted BEFORE the first delivery of that over is bowled.
 */
export function isOverLocked(
  inningsBalls: Ball[],
  innings: number,
  targetOver: number,
  totalOvers: number
): { locked: boolean; reason?: string } {
  if (targetOver < 1 || targetOver > totalOvers) {
    return { locked: true, reason: `Over must be between 1 and ${totalOvers}.` };
  }

  const ballsInThisInnings = inningsBalls.filter((b) => b.innings === innings);
  const completedInningsSet = new Set<number>();

  // If innings 2 already has balls, innings 1 is locked completely
  if (innings === 1 && inningsBalls.some((b) => b.innings === 2)) {
    return { locked: true, reason: 'Innings 1 has already concluded.' };
  }

  const legalBalls = ballsInThisInnings.filter((b) => b.legal).length;
  const wickets = ballsInThisInnings.filter((b) => b.wicket).length;
  if (wickets >= 10 || legalBalls >= totalOvers * 6) {
    completedInningsSet.add(innings);
  }
  if (completedInningsSet.has(innings)) {
    return { locked: true, reason: `Innings ${innings} is already complete.` };
  }

  const anyBallInOrAfterTargetOver = ballsInThisInnings.some((b) => b.over >= targetOver);
  if (anyBallInOrAfterTargetOver) {
    return {
      locked: true,
      reason: `Over ${targetOver} has already started and predictions are locked.`,
    };
  }

  // Also check if previous over already bowled all 6 legal balls (so mathematically we're at the start of targetOver)
  // Allowed if no ball of targetOver has been bowled yet.
  const startedOversLegalCount = Math.floor(legalBalls / 6);
  if (legalBalls > 0 && targetOver <= startedOversLegalCount) {
    return {
      locked: true,
      reason: `Over ${targetOver} has already been completed.`,
    };
  }

  return { locked: false };
}

function getTeamsForInnings(match: Match, innings: number) {
  if (innings === 1) {
    return { batting: match.teamA, bowling: match.teamB };
  }
  return { batting: match.teamB, bowling: match.teamA };
}

export function buildInningsScorecard(
  match: Match,
  innings: number,
  allCycleBalls: Ball[],
  target: number | null
): InningsScorecard {
  const { batting, bowling } = getTeamsForInnings(match, innings);
  const balls = allCycleBalls
    .filter((b) => b.innings === innings)
    .sort((a, b) => a.seq - b.seq);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  const extras = { total: 0, wides: 0, noBalls: 0, byes: 0, legByes: 0 };

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, BowlerStats>();
  const overMap = new Map<number, OverSummary>();
  const fallOfWickets: FallOfWicket[] = [];

  const ensureBatter = (name: string): BatterStats => {
    let stat = batterMap.get(name);
    if (!stat) {
      stat = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: null,
        onStrike: false,
        atCrease: false,
      };
      batterMap.set(name, stat);
    }
    return stat;
  };

  const ensureBowler = (name: string): BowlerStats => {
    let stat = bowlerMap.get(name);
    if (!stat) {
      stat = {
        name,
        overs: '0.0',
        legalBalls: 0,
        runs: 0,
        wickets: 0,
        economy: 0,
        maidens: 0,
        wides: 0,
        noBalls: 0,
        isCurrent: false,
      };
      bowlerMap.set(name, stat);
    }
    return stat;
  };

  const ensureOver = (overNum: number): OverSummary => {
    let ov = overMap.get(overNum);
    if (!ov) {
      ov = {
        innings,
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        complete: false,
        bucket: '0-5',
        balls: [],
      };
      overMap.set(overNum, ov);
    }
    return ov;
  };

  // Track bowler runs per over for maidens
  const overBowlerRuns = new Map<number, { bowler: string; runs: number; legalBalls: number }>();

  for (const ball of balls) {
    runs += ball.runs;
    if (ball.legal) {
      legalBalls += 1;
    }

    if (ball.extra !== 'none') {
      extras.total += ball.extraRuns;
      if (ball.extra === 'wide') extras.wides += ball.extraRuns;
      if (ball.extra === 'noball') extras.noBalls += ball.extraRuns;
      if (ball.extra === 'bye') extras.byes += ball.extraRuns;
      if (ball.extra === 'legbye') extras.legByes += ball.extraRuns;
    }

    const batter = ensureBatter(ball.batter);
    ensureBatter(ball.nonStriker);
    // Wides don't count as balls faced by batter
    if (ball.extra !== 'wide') {
      batter.balls += 1;
    }
    if (ball.batRuns > 0) {
      batter.runs += ball.batRuns;
      if (ball.batRuns === 4) batter.fours += 1;
      if (ball.batRuns === 6) batter.sixes += 1;
    }
    batter.strikeRate = batter.balls > 0 ? Number(((batter.runs / batter.balls) * 100).toFixed(1)) : 0;

    const bowler = ensureBowler(ball.bowler);
    // Byes and leg byes are not charged against bowler figures
    const bowlerConceded = ball.extra === 'bye' || ball.extra === 'legbye' ? 0 : ball.runs;
    bowler.runs += bowlerConceded;
    if (ball.legal) {
      bowler.legalBalls += 1;
    }
    if (ball.extra === 'wide') bowler.wides += 1;
    if (ball.extra === 'noball') bowler.noBalls += 1;

    const ob = overBowlerRuns.get(ball.over) || { bowler: ball.bowler, runs: 0, legalBalls: 0 };
    ob.runs += bowlerConceded;
    if (ball.legal) ob.legalBalls += 1;
    overBowlerRuns.set(ball.over, ob);

    const overSummary = ensureOver(ball.over);
    overSummary.runs += ball.runs;
    if (ball.legal) overSummary.legalBalls += 1;
    if (ball.wicket) overSummary.wickets += 1;
    overSummary.balls.push({
      seq: ball.seq,
      label: formatBallLabel(ball),
      runs: ball.runs,
      wicket: ball.wicket,
      extra: ball.extra,
      legal: ball.legal,
    });

    if (ball.wicket) {
      wickets += 1;
      const dismissedName = ball.dismissedBatter || ball.batter;
      const dismissedStat = ensureBatter(dismissedName);
      dismissedStat.out = true;
      dismissedStat.dismissal =
        ball.wicketType === 'run out'
          ? `run out`
          : ball.wicketType === 'bowled'
            ? `b ${ball.bowler}`
            : ball.wicketType === 'lbw'
              ? `lbw b ${ball.bowler}`
              : `c fielder b ${ball.bowler}`;
      if (ball.wicketType !== 'run out') {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: wickets,
        runs,
        overs: formatOvers(legalBalls),
        batter: dismissedName,
        bowler: ball.bowler,
        wicketType: ball.wicketType || 'caught',
      });
    }
  }

  // Finalize overs & maidens
  const overSummaries = Array.from(overMap.values()).sort((a, b) => a.over - b.over);
  for (const ov of overSummaries) {
    ov.complete = ov.legalBalls >= 6;
    ov.bucket = getBucketForRuns(ov.runs);
    const ob = overBowlerRuns.get(ov.over);
    if (ob && ob.legalBalls >= 6 && ob.runs === 0) {
      const bStat = bowlerMap.get(ob.bowler);
      if (bStat) bStat.maidens += 1;
    }
  }

  for (const bw of bowlerMap.values()) {
    bw.overs = formatOvers(bw.legalBalls);
    bw.economy = bw.legalBalls > 0 ? Number(((bw.runs / bw.legalBalls) * 6).toFixed(2)) : 0;
  }

  // Identify current batters and bowler from last ball
  if (balls.length > 0) {
    const last = balls[balls.length - 1];
    const activeNames = getNextCreasePair(batting.players, batterMap, last);
    if (activeNames.striker) {
      const s = batterMap.get(activeNames.striker);
      if (s && !s.out) {
        s.onStrike = true;
        s.atCrease = true;
      }
    }
    if (activeNames.nonStriker) {
      const ns = batterMap.get(activeNames.nonStriker);
      if (ns && !ns.out) {
        ns.atCrease = true;
      }
    }
    const lastBowler = bowlerMap.get(last.bowler);
    if (lastBowler) lastBowler.isCurrent = true;
  }

  let completionReason: InningsScorecard['completionReason'] = null;
  if (target !== null && runs >= target) {
    completionReason = 'target_chased';
  } else if (wickets >= 10) {
    completionReason = 'all_out';
  } else if (legalBalls >= match.totalOvers * 6) {
    completionReason = 'overs_complete';
  }

  return {
    innings,
    battingTeam: batting.name,
    battingCode: batting.code,
    bowlingTeam: bowling.name,
    bowlingCode: bowling.code,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    extras,
    batters: Array.from(batterMap.values()),
    bowlers: Array.from(bowlerMap.values()),
    fallOfWickets,
    overSummaries,
    complete: completionReason !== null,
    completionReason,
  };
}

function getNextCreasePair(
  battingOrder: string[],
  batterMap: Map<string, BatterStats>,
  lastBall: Ball
): { striker: string | null; nonStriker: string | null } {
  const notOutSeen = new Set<string>();
  const candidates = [lastBall.batter, lastBall.nonStriker];

  for (const name of candidates) {
    const st = batterMap.get(name);
    if (st && !st.out) {
      notOutSeen.add(name);
    }
  }

  // Fill any fallen slot with next unused batter from order
  for (const name of battingOrder) {
    if (notOutSeen.size >= 2) break;
    const st = batterMap.get(name);
    if (!st) {
      notOutSeen.add(name);
    } else if (!st.out) {
      notOutSeen.add(name);
    }
  }

  const pair = Array.from(notOutSeen);
  let striker: string | null = lastBall.batter;
  let nonStriker: string | null = lastBall.nonStriker;

  if (lastBall.wicket) {
    const dismissed = lastBall.dismissedBatter || lastBall.batter;
    const survivor = pair.find((p) => p !== dismissed) ?? null;
    const incoming = battingOrder.find((name) => {
      const st = batterMap.get(name);
      return !st && name !== survivor;
    }) ?? null;
    striker = incoming ?? survivor;
    nonStriker = survivor === striker ? null : survivor;
  } else {
    // Rotate strike on odd bat/bye/legbye runs
    const rotateRuns =
      lastBall.extra === 'wide' ? Math.max(0, lastBall.extraRuns - 1) : lastBall.batRuns + (lastBall.extra === 'bye' || lastBall.extra === 'legbye' ? lastBall.extraRuns : 0);
    if (rotateRuns % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }
  }

  // Rotate strike at end of over (6 legal balls)
  if (lastBall.legal && lastBall.ballInOver === 6) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  return { striker, nonStriker };
}

export function computeScorecard(match: Match, cycleBalls: Ball[]): Scorecard {
  const sorted = [...cycleBalls].sort((a, b) => a.seq - b.seq);
  const inn1 = buildInningsScorecard(match, 1, sorted, null);
  const hasInn2Balls = sorted.some((b) => b.innings === 2);
  const target = inn1.complete ? inn1.runs + 1 : null;
  const inn2 =
    hasInn2Balls || inn1.complete ? buildInningsScorecard(match, 2, sorted, target) : null;

  const inningsList = inn2 ? [inn1, inn2] : [inn1];
  const currentInningsObj = inn2 ? inn2 : inn1;
  const currentInnings = currentInningsObj.innings;

  let status = match.status;
  let resultText: string | null = null;
  if (inn2 && inn2.complete) {
    status = 'completed';
    if (target !== null && inn2.runs >= target) {
      const wkLeft = 10 - inn2.wickets;
      resultText = `${inn2.battingTeam} won by ${wkLeft} wicket${wkLeft === 1 ? '' : 's'}`;
    } else if (target !== null && inn2.runs === target - 1) {
      resultText = 'Match tied';
    } else if (target !== null) {
      const runMargin = target - 1 - inn2.runs;
      resultText = `${inn1.battingTeam} won by ${runMargin} run${runMargin === 1 ? '' : 's'}`;
    }
  } else if (match.status === 'completed' && !inn2) {
    status = 'completed';
  }

  const runsNeeded =
    currentInnings === 2 && target !== null && !currentInningsObj.complete
      ? Math.max(0, target - currentInningsObj.runs)
      : null;
  const ballsRemaining =
    currentInnings === 2 && !currentInningsObj.complete
      ? Math.max(0, match.totalOvers * 6 - currentInningsObj.legalBalls)
      : null;
  const requiredRunRate =
    runsNeeded !== null && ballsRemaining !== null && ballsRemaining > 0
      ? Number(((runsNeeded / ballsRemaining) * 6).toFixed(2))
      : null;

  const currentInningsBalls = sorted.filter((b) => b.innings === currentInnings);
  const lastOverBall = currentInningsBalls[currentInningsBalls.length - 1];
  let activeOverNum = 1;
  let legalBallsInActiveOver = 0;
  let runsInActiveOver = 0;

  if (lastOverBall) {
    const lastOverSummary = currentInningsObj.overSummaries.find(
      (o) => o.over === lastOverBall.over
    );
    if (lastOverSummary && lastOverSummary.complete) {
      activeOverNum = Math.min(match.totalOvers, lastOverBall.over + 1);
      legalBallsInActiveOver = 0;
      runsInActiveOver = 0;
    } else {
      activeOverNum = lastOverBall.over;
      legalBallsInActiveOver = lastOverSummary?.legalBalls ?? 0;
      runsInActiveOver = lastOverSummary?.runs ?? 0;
    }
  }

  // Next open over for prediction: strictly one that has NOT had a ball bowled yet
  let nextOpenInnings = currentInnings;
  let nextOpenOver = 1;
  let available = true;

  if (currentInningsObj.complete) {
    if (currentInnings === 1) {
      nextOpenInnings = 2;
      nextOpenOver = 1;
      available = true;
    } else {
      available = false;
      nextOpenOver = match.totalOvers;
    }
  } else if (currentInningsBalls.length === 0) {
    nextOpenOver = 1;
    available = true;
  } else {
    const maxOverStarted = Math.max(...currentInningsBalls.map((b) => b.over));
    const candidate = maxOverStarted + 1;
    if (candidate <= match.totalOvers) {
      nextOpenOver = candidate;
      available = true;
    } else if (currentInnings === 1) {
      nextOpenInnings = 2;
      nextOpenOver = 1;
      available = true;
    } else {
      nextOpenOver = match.totalOvers;
      available = false;
    }
  }

  const currentBatters = currentInningsObj.batters
    .filter((b) => b.atCrease && !b.out)
    .sort((a, b) => Number(b.onStrike) - Number(a.onStrike));
  const currentBowler = currentInningsObj.bowlers.find((b) => b.isCurrent) ?? null;

  return {
    matchId: match.id,
    cycle: match.currentCycle,
    currentInnings,
    status,
    resultText,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    latestSeq: sorted.length > 0 ? sorted[sorted.length - 1].seq : 0,
    recentBalls: sorted.slice(-12).reverse(),
    innings: inningsList,
    currentBatters,
    currentBowler,
    nextOpenOver: {
      innings: nextOpenInnings,
      over: nextOpenOver,
      available,
    },
    activeOver: {
      innings: currentInnings,
      over: activeOverNum,
      legalBallsInOver: legalBallsInActiveOver,
      runsInOver: runsInActiveOver,
    },
  };
}

export interface GeneratedDelivery {
  innings: number;
  over: number;
  ballInOver: number;
  legal: boolean;
  runs: number;
  batRuns: number;
  extraRuns: number;
  extra: ExtraType;
  wicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  shouldResetCycle?: boolean;
}

export function generateNextDelivery(
  match: Match,
  cycleBalls: Ball[],
  override?: Partial<{
    runs: number;
    batRuns: number;
    extra: ExtraType;
    wicket: boolean;
    wicketType: string;
    batter: string;
    bowler: string;
  }>
): GeneratedDelivery {
  const scorecard = computeScorecard(match, cycleBalls);
  let innings = scorecard.currentInnings;
  let innCard = scorecard.innings.find((i) => i.innings === innings)!;

  if (innCard.complete) {
    if (innings === 1) {
      innings = 2;
      innCard = {
        ...innCard,
        innings: 2,
        legalBalls: 0,
        wickets: 0,
        runs: 0,
        complete: false,
      };
    } else {
      // Match already finished — caller should reset cycle for demo matches
      return {
        innings: 1,
        over: 1,
        ballInOver: 1,
        legal: true,
        runs: 0,
        batRuns: 0,
        extraRuns: 0,
        extra: 'none',
        wicket: false,
        wicketType: null,
        dismissedBatter: null,
        batter: match.teamA.players[0],
        nonStriker: match.teamA.players[1],
        bowler: match.teamB.bowlers[0],
        shouldResetCycle: true,
      };
    }
  }

  const { batting, bowling } = getTeamsForInnings(match, innings);
  const innBalls = cycleBalls
    .filter((b) => b.innings === innings)
    .sort((a, b) => a.seq - b.seq);

  const legalBallsSoFar = innBalls.filter((b) => b.legal).length;
  const over = Math.floor(legalBallsSoFar / 6) + 1;
  const currentLegalInOver = legalBallsSoFar % 6;

  // Determine crease batters
  let batter = batting.players[0];
  let nonStriker = batting.players[1];

  if (innBalls.length > 0) {
    const batterMap = new Map<string, BatterStats>();
    for (const st of innCard.batters) batterMap.set(st.name, st);
    const pair = getNextCreasePair(batting.players, batterMap, innBalls[innBalls.length - 1]);
    batter = pair.striker || batting.players[Math.min(batting.players.length - 1, innCard.wickets + 1)];
    nonStriker =
      pair.nonStriker ||
      batting.players.find((p) => p !== batter && !batterMap.get(p)?.out) ||
      batting.players[Math.min(batting.players.length - 1, innCard.wickets + 2)];
  }

  if (override?.batter) batter = override.batter;

  const bowler =
    override?.bowler || bowling.bowlers[(over - 1) % bowling.bowlers.length] || bowling.players[bowling.players.length - 1];

  // Determine ball outcome
  let extra: ExtraType = override?.extra ?? 'none';
  let wicket = override?.wicket ?? false;
  let wicketType: string | null = override?.wicketType ?? null;
  let batRuns = 0;
  let extraRuns = 0;

  if (override && (override.runs !== undefined || override.batRuns !== undefined || override.extra || override.wicket)) {
    if (extra === 'wide' || extra === 'noball') {
      extraRuns = 1;
      batRuns = override.batRuns ?? Math.max(0, (override.runs ?? 1) - 1);
    } else if (extra === 'bye' || extra === 'legbye') {
      extraRuns = Math.max(1, override.runs ?? 1);
      batRuns = 0;
    } else {
      batRuns = wicket ? 0 : override.batRuns ?? override.runs ?? 0;
    }
    if (wicket && !wicketType) {
      wicketType = 'caught';
    }
  } else {
    // Realistic T20 outcome distribution
    const roll = Math.random();
    const isDeathOvers = over >= 16 || (innings === 2 && (scorecard.requiredRunRate ?? 0) > 10.5);
    if (roll < 0.045) {
      extra = 'wide';
      extraRuns = 1;
    } else if (roll < 0.062) {
      extra = 'noball';
      extraRuns = 1;
      batRuns = Math.random() < 0.35 ? 4 : Math.random() < 0.5 ? 1 : 0;
    } else if (roll < 0.075) {
      extra = 'legbye';
      extraRuns = Math.random() < 0.8 ? 1 : 2;
    } else if (roll < 0.135) {
      wicket = true;
      const wTypes = ['caught', 'bowled', 'lbw', 'caught', 'run out'];
      wicketType = wTypes[Math.floor(Math.random() * wTypes.length)];
    } else if (roll < 0.36) {
      batRuns = 0;
    } else if (roll < 0.65) {
      batRuns = 1;
    } else if (roll < 0.76) {
      batRuns = 2;
    } else if (roll < 0.775) {
      batRuns = 3;
    } else if (roll < (isDeathOvers ? 0.90 : 0.92)) {
      batRuns = 4;
    } else {
      batRuns = 6;
    }
  }

  const legal = extra !== 'wide' && extra !== 'noball';
  const ballInOver = legal ? currentLegalInOver + 1 : currentLegalInOver;
  const runs = batRuns + extraRuns;
  const dismissedBatter = wicket ? batter : null;

  return {
    innings,
    over,
    ballInOver,
    legal,
    runs,
    batRuns,
    extraRuns,
    extra,
    wicket,
    wicketType,
    dismissedBatter,
    batter,
    nonStriker,
    bowler,
  };
}

export function buildFallbackCommentary(ball: Ball, scorecard: Scorecard): string {
  const inn = scorecard.innings.find((i) => i.innings === ball.innings);
  const scoreStr = inn ? `${inn.runs}/${inn.wickets} (${inn.overs})` : '';
  if (ball.wicket) {
    const how =
      ball.wicketType === 'bowled'
        ? 'cleans him up!'
        : ball.wicketType === 'lbw'
          ? 'traps him in front!'
          : ball.wicketType === 'run out'
            ? 'direct hit and gone!'
            : 'finds the fielder in the deep!';
    return `OUT! ${ball.bowler} ${how} ${ball.dismissedBatter || ball.batter} departs (${scoreStr}).`;
  }
  if (ball.extra === 'wide') {
    return `Wide ball from ${ball.bowler}, drifting outside the tramline — ${ball.runs} extra added (${scoreStr}).`;
  }
  if (ball.extra === 'noball') {
    return `No-ball! ${ball.bowler} oversteps${ball.batRuns > 0 ? ` and ${ball.batter} punishes it for ${ball.batRuns}` : ''} (${scoreStr}).`;
  }
  if (ball.extra === 'bye' || ball.extra === 'legbye') {
    return `${ball.runs} ${ball.extra === 'bye' ? 'bye' : 'leg bye'} taken quickly off ${ball.bowler} (${scoreStr}).`;
  }
  if (ball.batRuns === 6) {
    return `SIX! ${ball.batter} launches ${ball.bowler} high into the stands! ${scoreStr}.`;
  }
  if (ball.batRuns === 4) {
    return `FOUR! Crisp timing from ${ball.batter} off ${ball.bowler}, races away to the fence (${scoreStr}).`;
  }
  if (ball.batRuns === 0) {
    return `Dot ball — ${ball.bowler} keeps it tight to ${ball.batter}, no run on offer.`;
  }
  return `${ball.batRuns} run${ball.batRuns === 1 ? '' : 's'} — ${ball.batter} works ${ball.bowler} into the gap to keep the strike moving.`;
}

export function buildMatchContextForAI(match: Match, scorecard: Scorecard, allBalls: Ball[]) {
  const innSummaries = scorecard.innings.map((inn) => {
    const topBatter = [...inn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
    const topBowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
    return {
      innings: inn.innings,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      score: `${inn.runs}/${inn.wickets}`,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      legalBalls: inn.legalBalls,
      runRate: inn.runRate,
      extras: inn.extras,
      topScorer: topBatter ? `${topBatter.name} (${topBatter.runs} off ${topBatter.balls})` : null,
      bestBowler: topBowler ? `${topBowler.name} (${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs})` : null,
      batters: inn.batters.map((b) => ({
        name: b.name,
        runs: b.runs,
        balls: b.balls,
        fours: b.fours,
        sixes: b.sixes,
        strikeRate: b.strikeRate,
        status: b.out ? b.dismissal || 'out' : b.atCrease ? 'not out (batting)' : 'not out',
      })),
      bowlers: inn.bowlers.map((bw) => ({
        name: bw.name,
        overs: bw.overs,
        runs: bw.runs,
        wickets: bw.wickets,
        economy: bw.economy,
        maidens: bw.maidens,
      })),
      fallOfWickets: inn.fallOfWickets,
      oversBreakdown: inn.overSummaries.map((o) => ({
        over: o.over,
        runs: o.runs,
        wickets: o.wickets,
        complete: o.complete,
        bucket: o.bucket,
      })),
    };
  });

  // Compute match-wide top scorer and top wicket taker
  const allBatters = scorecard.innings.flatMap((i) => i.batters);
  const overallTopScorer =
    [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const allBowlers = scorecard.innings.flatMap((i) => i.bowlers);
  const overallTopBowler =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;

  return {
    match: {
      id: match.id,
      title: match.title,
      format: match.format,
      venue: `${match.venue}, ${match.city}`,
      toss: match.toss,
      status: scorecard.status,
      totalOvers: match.totalOvers,
      resultText: scorecard.resultText,
    },
    currentSituation: {
      currentInnings: scorecard.currentInnings,
      target: scorecard.target,
      runsNeeded: scorecard.runsNeeded,
      ballsRemaining: scorecard.ballsRemaining,
      requiredRunRate: scorecard.requiredRunRate,
      overallTopScorer: overallTopScorer
        ? `${overallTopScorer.name}: ${overallTopScorer.runs} runs (${overallTopScorer.balls} balls, ${overallTopScorer.fours}x4, ${overallTopScorer.sixes}x6)`
        : null,
      overallTopBowler: overallTopBowler
        ? `${overallTopBowler.name}: ${overallTopBowler.wickets}/${overallTopBowler.runs} (${overallTopBowler.overs} overs)`
        : null,
    },
    innings: innSummaries,
    recentBalls: allBalls.slice(-10).map((b) => ({
      seq: b.seq,
      over: `${b.over - 1}.${b.ballInOver}`,
      innings: b.innings,
      batter: b.batter,
      bowler: b.bowler,
      runs: b.runs,
      extra: b.extra,
      wicket: b.wicket,
      wicketType: b.wicketType,
    })),
  };
}
