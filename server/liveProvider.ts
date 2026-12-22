import { startDemoSimulator, stopDemoSimulator } from './simulator.ts';
import {
  getCricketFeedSnapshot,
  CURRENT_POLL_INTERVAL_MS,
  startCricketSync,
  stopCricketSync,
} from './cricketSync.ts';
import type { ExternalMatch } from '../src/shared/types.ts';

export type ProviderMode = 'external_api' | 'demo_simulator';

export interface LiveProviderStatus {
  mode: ProviderMode;
  configured: boolean;
  quotaExceeded: boolean;
  pollIntervalMs: number;
  lastExternalSyncAt: string | null;
  lastCurrentSyncAt: string | null;
  lastUpcomingSyncAt: string | null;
  lastExternalMatches: Array<{ name: string; status: string; score: string }>;
  liveCount: number;
  upcomingCount: number;
  detailedMatches: ExternalMatch[];
  lastError: string | null;
}

export function getLiveProviderStatus(): LiveProviderStatus {
  const snapshot = getCricketFeedSnapshot();
  const combined = [...snapshot.live, ...snapshot.recent];
  const lastExternalMatches = combined.slice(0, 6).map((m) => ({
    name: m.name,
    status: m.status,
    score:
      m.score.length > 0
        ? m.score.map((s) => `${s.inning} ${s.r}/${s.w} (${s.o})`.trim()).join(' · ')
        : m.startTimeIST || 'Score pending',
  }));

  return {
    mode: snapshot.mode,
    configured: snapshot.configured,
    quotaExceeded: snapshot.quotaExceeded,
    pollIntervalMs: CURRENT_POLL_INTERVAL_MS,
    lastExternalSyncAt: snapshot.lastCurrentSyncAt,
    lastCurrentSyncAt: snapshot.lastCurrentSyncAt,
    lastUpcomingSyncAt: snapshot.lastUpcomingSyncAt,
    lastExternalMatches,
    liveCount: snapshot.live.length,
    upcomingCount: snapshot.upcoming.length,
    detailedMatches: combined.slice(0, 12),
    lastError: snapshot.lastError,
  };
}

export function startLiveProvider(): void {
  // Always keep the interactive ball-by-ball demo match live so replay,
  // predictions, Q&A, and 50-client WS contracts continue working cleanly
  // even when CRICKET_API_KEY hits its free-tier daily quota.
  startDemoSimulator();

  // Layer real CricketData.org sync on top (primary instance only, quota-protected).
  startCricketSync();
}

export function stopLiveProvider(): void {
  stopCricketSync();
  stopDemoSimulator();
}
