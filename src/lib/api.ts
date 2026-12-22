import type {
  Ball,
  ChatMessage,
  CricketFeedResponse,
  ExternalMatch,
  ExtraType,
  InningsSummary,
  LeaderboardEntry,
  Match,
  MatchPollState,
  PollOption,
  Prediction,
  PredictionBucket,
  PredictionDistribution,
  Scorecard,
  User,
  WinProbability,
} from '../shared/types.ts';

let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(path, { ...init, headers });
  let payload: Record<string, unknown> = {};
  try {
    payload = (await res.json()) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  if (!res.ok) {
    const errMsg = typeof payload.error === 'string' ? payload.error : `Request failed (${res.status})`;
    throw new ApiError(res.status, errMsg, payload);
  }
  return payload as T;
}

export interface MatchListItem extends Match {
  viewers: number;
  scorecard: Scorecard | null;
}

export interface MatchDetailResponse {
  match: Match;
  scorecard: Scorecard;
  winProbability: WinProbability;
  poll: MatchPollState;
  inningsSummaries: InningsSummary[];
  recentBalls: Ball[];
  chat: ChatMessage[];
  leaderboard: LeaderboardEntry[];
  viewers: number;
  provider: 'external_api' | 'demo_simulator';
}

export const api = {
  getAuthStatus: () => request<{ adminClaimOpen: boolean }>('/api/auth/status'),
  signup: (email: string, password: string, name: string) =>
    request<{ token: string; user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  claimAdmin: (email: string, password: string, name: string) =>
    request<{ token: string; user: User }>('/api/auth/claim-admin', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  getMatches: () => request<{ matches: MatchListItem[] }>('/api/matches'),
  getMatchDetail: (matchId: string) => request<MatchDetailResponse>(`/api/matches/${encodeURIComponent(matchId)}`),
  getBallsSince: (matchId: string, since: number) =>
    request<{ balls: Ball[] }>(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`),
  getPredictions: (matchId: string) =>
    request<{
      nextOpenOver: { innings: number; over: number; available: boolean };
      distribution: PredictionDistribution;
      predictions: Prediction[];
    }>(`/api/matches/${encodeURIComponent(matchId)}/predictions`),
  submitPrediction: (matchId: string, innings: number, over: number, bucket: PredictionBucket) =>
    request<{ prediction: Prediction; distribution: PredictionDistribution }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: 'POST',
        body: JSON.stringify({ innings, over, bucket }),
      }
    ),
  getLeaderboard: (matchId: string) =>
    request<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`),
  getPoll: (matchId: string) =>
    request<{ poll: MatchPollState }>(`/api/matches/${encodeURIComponent(matchId)}/poll`),
  votePoll: (matchId: string, option: PollOption) =>
    request<{ poll: MatchPollState }>(`/api/matches/${encodeURIComponent(matchId)}/poll/vote`, {
      method: 'POST',
      body: JSON.stringify({ option }),
    }),
  getProviderStatus: () =>
    request<{
      mode: 'external_api' | 'demo_simulator';
      configured: boolean;
      quotaExceeded?: boolean;
      lastExternalSyncAt: string | null;
      lastCurrentSyncAt?: string | null;
      lastUpcomingSyncAt?: string | null;
      lastExternalMatches: Array<{ name: string; status: string; score: string }>;
      detailedMatches?: ExternalMatch[];
      liveCount?: number;
      upcomingCount?: number;
      lastError?: string | null;
    }>('/api/provider/status'),
  getCricketMatches: () => request<CricketFeedResponse>('/api/cricket/matches'),
  getUpcomingMatches: () =>
    request<{
      upcoming: ExternalMatch[];
      lastUpcomingSyncAt: string | null;
      configured: boolean;
      quotaExceeded: boolean;
    }>('/api/cricket/upcoming'),
  syncMatches: () =>
    request<{
      ok: boolean;
      result: {
        didSyncCurrent: boolean;
        didSyncUpcoming: boolean;
        quotaExceeded: boolean;
        skippedReason?: string;
        error: string | null;
      };
      feed: CricketFeedResponse;
    }>('/api/matches/sync', { method: 'POST' }),
  getChat: (matchId: string) =>
    request<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(matchId)}/chat`),
  sendChat: (matchId: string, text: string) =>
    request<{ message: ChatMessage; remainingInWindow: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: 'POST',
        body: JSON.stringify({ text }),
      }
    ),
  askMatch: (matchId: string, question: string) =>
    request<{ answer: string; grounded: boolean; asOfSeq: number }>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      {
        method: 'POST',
        body: JSON.stringify({ question }),
      }
    ),
  simulateBall: (
    matchId: string,
    override?: { runs?: number; extra?: ExtraType; wicket?: boolean; wicketType?: string }
  ) =>
    request<{ ball: Ball; scorecard: Scorecard; overCompleted: unknown }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      {
        method: 'POST',
        body: JSON.stringify(override ?? {}),
      }
    ),
  getPushPublicKey: () =>
    request<{ publicKey: string; enabled: boolean; persistent: boolean }>('/api/push/public-key'),
  subscribePush: (subscription: PushSubscriptionJSON, matchId: string) =>
    request<{ ok: boolean }>('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription, matchId }),
    }),
  unsubscribePush: (endpoint: string) =>
    request<{ ok: boolean }>('/api/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    }),
};
