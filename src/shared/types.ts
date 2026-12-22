export type UserRole = 'fan' | 'admin';

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export type PredictionBucket = '0-5' | '6-10' | '11+';

export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';

export type MatchStatus = 'live' | 'completed' | 'upcoming';

export interface MatchTeam {
  code: string;
  name: string;
  color: string;
  players: string[];
  bowlers: string[];
}

export interface Match {
  id: string;
  title: string;
  shortTitle: string;
  format: string;
  venue: string;
  city: string;
  toss: string;
  status: MatchStatus;
  totalOvers: number;
  teamA: MatchTeam;
  teamB: MatchTeam;
  currentCycle: number;
  isDemo: boolean;
  updatedAt: string;
}

export interface Ball {
  id: string;
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number; // 1-indexed over number (1..20)
  ballInOver: number; // 1..6 for legal balls, or current legal count for extras
  legal: boolean;
  runs: number; // total runs credited to team on this delivery (bat + extras)
  batRuns: number;
  extraRuns: number;
  extra: ExtraType;
  wicket: boolean;
  wicketType: string | null;
  dismissedBatter: string | null;
  batter: string;
  nonStriker: string;
  bowler: string;
  commentary: string | null;
  commentarySource: 'gemini' | 'fallback' | null;
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string | null;
  onStrike: boolean;
  atCrease: boolean;
}

export interface BowlerStats {
  name: string;
  overs: string;
  legalBalls: number;
  runs: number;
  wickets: number;
  economy: number;
  maidens: number;
  wides: number;
  noBalls: number;
  isCurrent: boolean;
}

export interface FallOfWicket {
  wicketNumber: number;
  runs: number;
  overs: string;
  batter: string;
  bowler: string;
  wicketType: string;
}

export interface OverSummary {
  innings: number;
  over: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  complete: boolean;
  bucket: PredictionBucket;
  balls: Array<{
    seq: number;
    label: string;
    runs: number;
    wicket: boolean;
    extra: ExtraType;
    legal: boolean;
  }>;
}

export interface InningsScorecard {
  innings: number;
  battingTeam: string;
  battingCode: string;
  bowlingTeam: string;
  bowlingCode: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string; // e.g. "4.3"
  runRate: number;
  extras: {
    total: number;
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
  };
  batters: BatterStats[];
  bowlers: BowlerStats[];
  fallOfWickets: FallOfWicket[];
  overSummaries: OverSummary[];
  complete: boolean;
  completionReason: 'all_out' | 'overs_complete' | 'target_chased' | null;
}

export interface Scorecard {
  matchId: string;
  cycle: number;
  currentInnings: number;
  status: MatchStatus;
  resultText: string | null;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  latestSeq: number;
  recentBalls: Ball[];
  innings: InningsScorecard[];
  currentBatters: BatterStats[];
  currentBowler: BowlerStats | null;
  nextOpenOver: {
    innings: number;
    over: number;
    available: boolean;
  };
  activeOver: {
    innings: number;
    over: number;
    legalBallsInOver: number;
    runsInOver: number;
  };
}

export interface Prediction {
  id: string;
  matchId: string;
  cycle: number;
  userId: string;
  userName?: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  scored: boolean;
  createdAt: string;
}

export interface PredictionDistribution {
  innings: number;
  over: number;
  total: number;
  counts: Record<PredictionBucket, number>;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exactHits: number;
  adjacentHits: number;
  totalPredictions: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export interface WinProbability {
  teamACode: string;
  teamBCode: string;
  teamA: number; // 0..100 integer percentage
  teamB: number; // 0..100 integer percentage (always sums to 100)
  source: 'gemini' | 'formula';
  updatedAt: string;
}

export type PollOption = 'teamA' | 'teamB' | 'tie';

export interface MatchPollState {
  matchId: string;
  question: string;
  total: number;
  options: Record<PollOption, number>;
  percentages: Record<PollOption, number>;
}

export interface InningsSummary {
  id: string;
  matchId: string;
  cycle: number;
  innings: number;
  headline: string;
  highlights: string[];
  createdAt: string;
}

export interface ExternalTeamInfo {
  name: string;
  shortname: string;
  img?: string;
}

export interface ExternalScore {
  r: number;
  w: number;
  o: number;
  inning: string;
}

export type ExternalMatchCategory = 'live' | 'recent' | 'upcoming';

export interface ExternalMatch {
  id: string;
  name: string;
  matchType: string;
  status: string;
  category: ExternalMatchCategory;
  venue: string;
  dateTimeGMT: string | null;
  startTimeIST: string | null;
  teams: string[];
  teamInfo: ExternalTeamInfo[];
  score: ExternalScore[];
  matchStarted: boolean;
  matchEnded: boolean;
  seriesId: string | null;
  updatedAt: string;
}

export interface CricketFeedResponse {
  mode: 'external_api' | 'demo_simulator';
  configured: boolean;
  quotaExceeded: boolean;
  lastCurrentSyncAt: string | null;
  lastUpcomingSyncAt: string | null;
  lastError: string | null;
  live: ExternalMatch[];
  recent: ExternalMatch[];
  upcoming: ExternalMatch[];
}

export type WsServerMessage =
  | {
      type: 'connected';
      matchId: string;
      latestSeq: number;
      replayCount: number;
      viewers: number;
    }
  | ({
      type: 'ball';
      seq: number;
      matchId: string;
      ball: Ball;
    } & Omit<Ball, 'id' | 'seq' | 'matchId'>)
  | {
      type: 'scorecard';
      matchId: string;
      scorecard: Scorecard;
    }
  | {
      type: 'commentary';
      matchId: string;
      seq: number;
      commentary: string;
      commentarySource: 'gemini' | 'fallback';
    }
  | {
      type: 'win_probability';
      matchId: string;
      winProbability: WinProbability;
    }
  | {
      type: 'chat';
      matchId: string;
      message: ChatMessage;
    }
  | {
      type: 'chat:message';
      matchId: string;
      message: ChatMessage;
    }
  | {
      type: 'poll:vote';
      matchId: string;
      poll: MatchPollState;
    }
  | {
      type: 'leaderboard';
      matchId: string;
      leaderboard: LeaderboardEntry[];
    }
  | {
      type: 'prediction_scored';
      matchId: string;
      innings: number;
      over: number;
      actualRuns: number;
      actualBucket: PredictionBucket;
    }
  | {
      type: 'innings_summary';
      matchId: string;
      summary: InningsSummary;
    }
  | {
      type: 'viewers';
      matchId: string;
      count: number;
    }
  | {
      type: 'cycle_reset';
      matchId: string;
      cycle: number;
      scorecard: Scorecard;
    }
  | {
      type: 'chat:error';
      error: string;
    }
  | {
      type: 'poll:error';
      error: string;
    }
  | {
      type: 'external_score_update';
      matchId: string;
      matches: Array<{
        name: string;
        status: string;
        score: string;
      }>;
      liveMatches?: ExternalMatch[];
      recentMatches?: ExternalMatch[];
      upcomingMatches?: ExternalMatch[];
      fetchedAt: string;
    }
  | {
      type: 'match:update';
      matchId: string;
      status: string;
      score: ExternalScore[];
    };
