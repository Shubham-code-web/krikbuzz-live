import {
  getSyncMeta,
  isIndiaSriLankaMatch,
  listExternalMatches,
  pruneExpiredUpcomingMatches,
  setSyncMeta,
  upsertExternalMatches,
} from './db.ts';
import { wsHub } from './ws.ts';
import type {
  CricketFeedResponse,
  ExternalMatch,
  ExternalMatchCategory,
  ExternalScore,
  ExternalTeamInfo,
} from '../src/shared/types.ts';

const DEFAULT_CRICKET_API_BASE = 'https://api.cricapi.com';
const MAX_SERIES_INFO_FETCHES = 4;

export function resolveCricApiEndpoints(rawUrl: string | undefined = process.env.CRICKET_API_URL): {
  currentUrl: string;
  upcomingUrl: string;
  seriesUrl: string;
  seriesInfoUrl: string;
} {
  let base = DEFAULT_CRICKET_API_BASE;
  const trimmed = rawUrl?.trim();
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        const host =
          parsed.hostname === 'cricapi.com' || parsed.hostname === 'www.cricapi.com'
            ? 'api.cricapi.com'
            : parsed.host;
        const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/v1\/.*$/i, '');
        base = `${parsed.protocol}//${host}${cleanPath}`;
      }
    } catch {
      base = DEFAULT_CRICKET_API_BASE;
    }
  }
  return {
    currentUrl: `${base}/v1/currentMatches`,
    upcomingUrl: `${base}/v1/matches`,
    seriesUrl: `${base}/v1/series`,
    seriesInfoUrl: `${base}/v1/series_info`,
  };
}

export const UPCOMING_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const CURRENT_POLL_INTERVAL_MS = 20 * 60 * 1000; // 20 minutes (1,200,000 ms)
export const ACTIVE_POLL_INTERVAL_MS = CURRENT_POLL_INTERVAL_MS;
export const IDLE_POLL_INTERVAL_MS = CURRENT_POLL_INTERVAL_MS;
export const RESTART_COOLDOWN_MS = 15 * 60 * 1000; // 15 minutes guard across restarts/HMR
const QUOTA_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour backoff after daily quota reached
const SCHEDULER_TICK_MS = 60 * 1000; // check eligibility every minute without burning quota

const META_LAST_CURRENT = 'cricapi_last_current_sync';
const META_LAST_UPCOMING = 'cricapi_last_upcoming_sync';
const META_QUOTA_UNTIL = 'cricapi_quota_cooldown_until';

let schedulerTimer: NodeJS.Timeout | null = null;
let lastError: string | null = null;
let quotaExceeded = false;
let syncInFlight = false;
let lastMemorySyncAttemptMs = 0;

type FetchLike = (url: string, init?: RequestInit) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
}>;

interface RawCricApiMatch {
  id?: unknown;
  name?: unknown;
  matchType?: unknown;
  status?: unknown;
  venue?: unknown;
  dateTimeGMT?: unknown;
  date?: unknown;
  teams?: unknown;
  teamInfo?: unknown;
  score?: unknown;
  matchStarted?: unknown;
  matchEnded?: unknown;
  series_id?: unknown;
}

export type CricApiInning = {
  r?: number;
  w?: number;
  o?: number;
  inning?: string;
};

export type CricApiMatch = {
  id: string;
  name: string;
  series_id?: string;
  matchType?: string;
  status?: string;
  venue?: string;
  dateTimeGMT?: string;
  teams?: string[];
  teamInfo?: ExternalTeamInfo[];
  matchStarted?: boolean;
  matchEnded?: boolean;
  score?: CricApiInning[];
};

export { isIndiaSriLankaMatch };

type SqlParam = string | number | bigint | null | NodeJS.ArrayBufferView;

interface DbLike {
  prepare: (sql: string) => { run: (...params: SqlParam[]) => unknown };
  exec: (sql: string) => unknown;
  transaction?: <T>(fn: (rows: T) => void) => (rows: T) => void;
}

/**
 * Persists CricAPI matches and normalized innings rows into SQLite transactionally,
 * and broadcasts a `match:update` event when an India/Sri Lanka fixture (in either
 * team name order) is present.
 */
export function saveMatchesToDb(
  dbInstance: DbLike,
  matches: CricApiMatch[],
  broadcast: (msg: unknown) => void
): void {
  const upsertMatch = dbInstance.prepare(`
    INSERT INTO external_matches (
      id, name, match_type, status, category, venue, date_time_gmt, start_time_ist,
      teams_json, team_info_json, score_json, match_started, match_ended, series_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      category = excluded.category,
      status = excluded.status,
      venue = excluded.venue,
      date_time_gmt = excluded.date_time_gmt,
      start_time_ist = excluded.start_time_ist,
      score_json = excluded.score_json,
      match_started = excluded.match_started,
      match_ended = excluded.match_ended,
      updated_at = excluded.updated_at
  `);

  const upsertInning = dbInstance.prepare(`
    INSERT INTO match_innings (match_id, inning_order, inning_label, runs, wickets, overs)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(match_id, inning_order) DO UPDATE SET
      inning_label = excluded.inning_label,
      runs = excluded.runs,
      wickets = excluded.wickets,
      overs = excluded.overs
  `);

  const now = new Date().toISOString();

  const writeRows = (rows: CricApiMatch[]) => {
    for (const m of rows) {
      const normalizedScore = normalizeScore(m.score);
      const started = Boolean(m.matchStarted);
      const ended = Boolean(m.matchEnded);
      const category: ExternalMatchCategory = ended
        ? 'recent'
        : started || hasActiveScore(normalizedScore)
          ? 'live'
          : 'upcoming';
      const dateTimeGMT = parseGmtTimestamp(m.dateTimeGMT ?? null);
      const startTimeIST = formatIstDateTime(m.dateTimeGMT ?? null);
      const statusText =
        category === 'upcoming' && !started && !ended
          ? 'upcoming'
          : (m.status ?? '').trim() || 'In progress';

      upsertMatch.run(
        m.id,
        m.name,
        (m.matchType ?? 't20').toUpperCase(),
        statusText,
        category,
        m.venue ?? '',
        dateTimeGMT,
        startTimeIST,
        JSON.stringify((m.teams ?? []).slice(0, 2)),
        JSON.stringify(normalizeTeamInfo(m.teamInfo)),
        JSON.stringify(normalizedScore),
        started ? 1 : 0,
        ended ? 1 : 0,
        m.series_id ?? null,
        now
      );

      (m.score ?? []).forEach((inn, idx) => {
        upsertInning.run(
          m.id,
          idx + 1,
          inn.inning ?? `Innings ${idx + 1}`,
          inn.r ?? 0,
          inn.w ?? 0,
          inn.o ?? 0
        );
      });
    }
  };

  if (typeof dbInstance.transaction === 'function') {
    dbInstance.transaction(writeRows)(matches);
  } else {
    dbInstance.exec('BEGIN IMMEDIATE');
    try {
      writeRows(matches);
      dbInstance.exec('COMMIT');
    } catch (err) {
      dbInstance.exec('ROLLBACK');
      throw err;
    }
  }

  const indVsSl = matches.find((m) => isIndiaSriLankaMatch(m));
  if (indVsSl) {
    broadcast({
      type: 'match:update',
      matchId: indVsSl.id,
      status: indVsSl.status ?? 'upcoming',
      score: indVsSl.score ?? [],
    });
  }
}

interface RawCricApiPayload {
  status?: unknown;
  reason?: unknown;
  data?: unknown;
}

export function sanitizeLogoUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return undefined;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254'
    ) {
      return undefined;
    }
    return parsed.toString();
  } catch {
    return undefined;
  }
}

export function parseGmtTimestamp(dateTimeGMT: string | null | undefined): string | null {
  if (!dateTimeGMT || typeof dateTimeGMT !== 'string') return null;
  const trimmed = dateTimeGMT.trim();
  if (!trimmed) return null;
  // CricAPI returns strings like "2026-12-21T14:00:00" without trailing Z (GMT)
  const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(trimmed)
    ? trimmed
    : `${trimmed.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

export function formatIstDateTime(dateTimeGMT: string | null | undefined): string | null {
  const iso = parseGmtTimestamp(dateTimeGMT);
  if (!iso) return null;
  const date = new Date(iso);
  try {
    const formatted = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
    }).format(date);
    return `${formatted} IST`;
  } catch {
    // Manual UTC+5:30 fallback
    const ist = new Date(date.getTime() + 330 * 60 * 1000);
    return `${ist.toISOString().slice(0, 16).replace('T', ' ')} IST`;
  }
}

function normalizeTeamInfo(raw: unknown): ExternalTeamInfo[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 2).map((item) => {
    const obj = item as { name?: unknown; shortname?: unknown; img?: unknown };
    const name = typeof obj.name === 'string' ? obj.name.trim() : 'Team';
    const shortname =
      typeof obj.shortname === 'string' && obj.shortname.trim().length > 0
        ? obj.shortname.trim().slice(0, 6).toUpperCase()
        : name.slice(0, 3).toUpperCase();
    const img = sanitizeLogoUrl(obj.img);
    return img ? { name, shortname, img } : { name, shortname };
  });
}

function normalizeScore(raw: unknown): ExternalScore[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, 6).map((item) => {
    const obj = item as { r?: unknown; w?: unknown; o?: unknown; inning?: unknown };
    return {
      r: typeof obj.r === 'number' && Number.isFinite(obj.r) ? obj.r : 0,
      w: typeof obj.w === 'number' && Number.isFinite(obj.w) ? obj.w : 0,
      o: typeof obj.o === 'number' && Number.isFinite(obj.o) ? obj.o : 0,
      inning: typeof obj.inning === 'string' ? obj.inning.trim() : 'Innings',
    };
  });
}

function hasActiveScore(score: ExternalScore[]): boolean {
  return score.some((s) => s.r > 0 || s.w > 0 || s.o > 0);
}

function parseTimestampMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function classifyMatchCategory(
  raw: RawCricApiMatch,
  source: 'current' | 'upcoming',
  score: ExternalScore[]
): ExternalMatchCategory {
  const started = Boolean(raw.matchStarted);
  const ended = Boolean(raw.matchEnded);
  const statusText = typeof raw.status === 'string' ? raw.status.toLowerCase() : '';

  if (source === 'upcoming') {
    if (started && !ended) return 'live';
    if (ended) return 'recent';
    if (hasActiveScore(score)) return 'live';
    return 'upcoming';
  }
  if (ended || statusText.includes(' won') || statusText.includes('tied') || statusText.includes('no result')) {
    return 'recent';
  }
  if (started || hasActiveScore(score)) return 'live';
  return 'upcoming';
}

export function normalizeCricApiMatches(
  payload: unknown,
  source: 'current' | 'upcoming',
  nowIso = new Date().toISOString()
): { items: ExternalMatch[]; quotaHit: boolean; error: string | null } {
  const p = payload as RawCricApiPayload | null;
  if (!p || typeof p !== 'object') {
    return { items: [], quotaHit: false, error: 'Malformed CricketData.org response.' };
  }

  if (typeof p.status === 'string' && p.status.toLowerCase() !== 'success') {
    const reason = typeof p.reason === 'string' ? p.reason : 'CricketData.org request failed.';
    const lower = reason.toLowerCase();
    const isQuota =
      lower.includes('limit') ||
      lower.includes('quota') ||
      lower.includes('hits') ||
      lower.includes('blocked') ||
      lower.includes('exceeded');
    return { items: [], quotaHit: isQuota, error: reason };
  }

  if (!Array.isArray(p.data)) {
    return { items: [], quotaHit: false, error: null };
  }

  const items: ExternalMatch[] = [];
  for (const rawItem of p.data as RawCricApiMatch[]) {
    const id = typeof rawItem.id === 'string' ? rawItem.id.trim() : '';
    if (!id) continue;
    const rawGmt =
      typeof rawItem.dateTimeGMT === 'string'
        ? rawItem.dateTimeGMT
        : typeof rawItem.date === 'string'
          ? rawItem.date
          : null;
    const dateTimeGMT = parseGmtTimestamp(rawGmt);
    const teams = Array.isArray(rawItem.teams)
      ? rawItem.teams.filter((t): t is string => typeof t === 'string').slice(0, 2)
      : [];

    const matchStarted = Boolean(rawItem.matchStarted);
    const matchEnded = Boolean(rawItem.matchEnded);
    const score = normalizeScore(rawItem.score);
    const category = classifyMatchCategory(rawItem, source, score);
    const rawStatus =
      typeof rawItem.status === 'string' && rawItem.status.trim()
        ? rawItem.status.trim()
        : '';
    // Guarantee unstarted upcoming fixtures persist with status = "upcoming"
    const status =
      category === 'upcoming' && !matchStarted && !matchEnded
        ? 'upcoming'
        : rawStatus || 'In progress';

    items.push({
      id,
      name: typeof rawItem.name === 'string' && rawItem.name.trim() ? rawItem.name.trim() : 'Cricket Match',
      matchType:
        typeof rawItem.matchType === 'string' && rawItem.matchType.trim()
          ? rawItem.matchType.trim().toUpperCase()
          : 'MATCH',
      status,
      category,
      venue: typeof rawItem.venue === 'string' && rawItem.venue.trim() ? rawItem.venue.trim() : 'Venue TBC',
      dateTimeGMT,
      startTimeIST: formatIstDateTime(rawGmt),
      teams,
      teamInfo: normalizeTeamInfo(rawItem.teamInfo),
      score,
      matchStarted,
      matchEnded,
      seriesId: typeof rawItem.series_id === 'string' ? rawItem.series_id.trim() : null,
      updatedAt: nowIso,
    });
  }

  return { items, quotaHit: false, error: null };
}

function summarizeForLegacyTicker(matches: ExternalMatch[]): Array<{ name: string; status: string; score: string }> {
  return matches.slice(0, 6).map((m) => ({
    name: m.name,
    status: m.status,
    score:
      m.score.length > 0
        ? m.score.map((s) => `${s.inning} ${s.r}/${s.w} (${s.o})`.trim()).join(' · ')
        : m.startTimeIST || 'Score pending',
  }));
}

async function fetchCricApiEndpoint(
  baseUrl: string,
  apiKey: string,
  fetchFn: FetchLike,
  params: Record<string, string> = { offset: '0' }
): Promise<{ ok: boolean; json?: unknown; quotaHit?: boolean; error?: string }> {
  const url = new URL(baseUrl);
  url.searchParams.set('apikey', apiKey);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetchFn(url.toString(), {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (res.status === 429) {
      return { ok: false, quotaHit: true, error: 'CricketData.org daily quota exceeded (HTTP 429).' };
    }
    if (!res.ok) {
      return { ok: false, error: `CricketData.org returned HTTP ${res.status}.` };
    }
    const json = await res.json();
    return { ok: true, json };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to reach CricketData.org.',
    };
  } finally {
    clearTimeout(timer);
  }
}

interface RawCricApiSeries {
  id?: unknown;
  name?: unknown;
  startDate?: unknown;
  endDate?: unknown;
  matches?: unknown;
}

function isQuotaPayload(payload: unknown): { quotaHit: boolean; error: string | null } {
  const p = payload as RawCricApiPayload | null;
  if (!p || typeof p !== 'object') {
    return { quotaHit: false, error: 'Malformed CricketData.org response.' };
  }
  if (typeof p.status === 'string' && p.status.toLowerCase() !== 'success') {
    const reason = typeof p.reason === 'string' ? p.reason : 'CricketData.org request failed.';
    const lower = reason.toLowerCase();
    const isQuota =
      lower.includes('limit') ||
      lower.includes('quota') ||
      lower.includes('hits') ||
      lower.includes('blocked') ||
      lower.includes('exceeded');
    return { quotaHit: isQuota, error: reason };
  }
  return { quotaHit: false, error: null };
}

function selectPrioritySeriesIds(seriesPayloads: unknown[], nowMs: number): string[] {
  const todayCutoff = nowMs - 24 * 60 * 60 * 1000;
  const deduped = new Map<string, { id: string; priority: number; startMs: number }>();

  for (const payload of seriesPayloads) {
    const p = payload as RawCricApiPayload | null;
    if (!p || !Array.isArray(p.data)) continue;
    for (const s of p.data as RawCricApiSeries[]) {
      const id = typeof s.id === 'string' ? s.id.trim() : '';
      const rawName = typeof s.name === 'string' ? s.name.trim() : '';
      if (!id || !rawName) continue;
      const endRaw = typeof s.endDate === 'string' ? s.endDate.trim() : '';
      if (endRaw) {
        const endMs = Date.parse(endRaw);
        if (Number.isFinite(endMs) && endMs < todayCutoff) continue;
      }
      const name = rawName.toLowerCase();
      let priority = 0;
      if (isIndiaSriLankaMatch({ name: rawName })) priority += 8;
      else if (/sri lanka/i.test(rawName)) priority += 4;
      if (name.includes('tour of india') || name.includes('india tour')) priority += 4;
      if (name.includes('t20') || name.includes('odi') || name.includes('test')) priority += 2;
      if (typeof s.matches === 'number' && s.matches > 0) priority += 1;
      const startMs = typeof s.startDate === 'string' ? Date.parse(s.startDate) : Number.MAX_SAFE_INTEGER;
      const entry = { id, priority, startMs: Number.isFinite(startMs) ? startMs : Number.MAX_SAFE_INTEGER };
      const existing = deduped.get(id);
      if (!existing || entry.priority > existing.priority) {
        deduped.set(id, entry);
      }
    }
  }

  return Array.from(deduped.values())
    .sort((a, b) => b.priority - a.priority || a.startMs - b.startMs)
    .slice(0, MAX_SERIES_INFO_FETCHES)
    .map((c) => c.id);
}

function extractSeriesInfoMatches(payload: unknown, nowIso: string): ExternalMatch[] {
  const data = (payload as { data?: { matchList?: unknown } } | null)?.data;
  if (!data || !Array.isArray(data.matchList)) return [];
  return normalizeCricApiMatches({ status: 'success', data: data.matchList }, 'upcoming', nowIso).items;
}

export function getCricketFeedSnapshot(): CricketFeedResponse {
  const configured = Boolean(process.env.CRICKET_API_KEY?.trim());
  const live = listExternalMatches('live');
  const recent = listExternalMatches('recent');
  const upcoming = listExternalMatches('upcoming');
  const lastCurrentSyncAt = getSyncMeta(META_LAST_CURRENT)?.value ?? null;
  const lastUpcomingSyncAt = getSyncMeta(META_LAST_UPCOMING)?.value ?? null;

  const cooldownUntilMs = parseTimestampMs(getSyncMeta(META_QUOTA_UNTIL)?.value);
  const inQuotaCooldown = cooldownUntilMs !== null && cooldownUntilMs > Date.now();
  const effectiveQuotaExceeded = quotaExceeded || inQuotaCooldown;
  const mode = configured && !effectiveQuotaExceeded && (live.length > 0 || recent.length > 0 || upcoming.length > 0)
    ? 'external_api'
    : 'demo_simulator';

  return {
    mode,
    configured,
    quotaExceeded: effectiveQuotaExceeded,
    lastCurrentSyncAt,
    lastUpcomingSyncAt,
    lastError,
    live,
    recent,
    upcoming,
  };
}

export function broadcastCricketFeed(): void {
  const snapshot = getCricketFeedSnapshot();
  const combined = [...snapshot.live, ...snapshot.recent];
  wsHub.broadcast('demo', {
    type: 'external_score_update',
    matchId: 'demo',
    matches: summarizeForLegacyTicker(combined),
    liveMatches: snapshot.live,
    recentMatches: snapshot.recent.slice(0, 12),
    upcomingMatches: snapshot.upcoming.slice(0, 20),
    fetchedAt: snapshot.lastCurrentSyncAt || new Date().toISOString(),
  });

  const indVsSl = [...snapshot.live, ...snapshot.upcoming].find((m) =>
    isIndiaSriLankaMatch(m)
  );
  if (indVsSl) {
    wsHub.broadcast('demo', {
      type: 'match:update',
      matchId: indVsSl.id,
      status: indVsSl.status,
      score: indVsSl.score ?? [],
    });
  }
}

export interface SyncOptions {
  apiKey?: string;
  fetchFn?: FetchLike;
  hasActiveViewers?: boolean;
  forceCurrent?: boolean;
  forceUpcoming?: boolean;
  nowMs?: number;
}

export interface SyncResult {
  didSyncCurrent: boolean;
  didSyncUpcoming: boolean;
  quotaExceeded: boolean;
  skippedReason?: string;
  error: string | null;
}

export async function syncCricketData(options: SyncOptions = {}): Promise<SyncResult> {
  const apiKey = (options.apiKey ?? process.env.CRICKET_API_KEY ?? '').trim();
  const fetchFn: FetchLike = options.fetchFn ?? ((url, init) => fetch(url, init));
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (!apiKey) {
    return { didSyncCurrent: false, didSyncUpcoming: false, quotaExceeded: false, skippedReason: 'no_api_key', error: null };
  }

  if (syncInFlight) {
    return { didSyncCurrent: false, didSyncUpcoming: false, quotaExceeded, skippedReason: 'in_flight', error: null };
  }

  const cooldownMs = parseTimestampMs(getSyncMeta(META_QUOTA_UNTIL)?.value);
  if (!options.forceCurrent && !options.forceUpcoming && cooldownMs !== null && cooldownMs > nowMs) {
    quotaExceeded = true;
    return {
      didSyncCurrent: false,
      didSyncUpcoming: false,
      quotaExceeded: true,
      skippedReason: 'quota_cooldown',
      error: lastError,
    };
  }

  const lastCurrentMs = parseTimestampMs(getSyncMeta(META_LAST_CURRENT)?.value);
  const lastUpcomingMs = parseTimestampMs(getSyncMeta(META_LAST_UPCOMING)?.value);

  if (!options.forceCurrent && !options.forceUpcoming) {
    // In-memory cooldown guard prevents rapid re-fetches across quick retries
    if (lastMemorySyncAttemptMs > 0 && nowMs - lastMemorySyncAttemptMs < RESTART_COOLDOWN_MS) {
      if (lastCurrentMs !== null && nowMs - lastCurrentMs < CURRENT_POLL_INTERVAL_MS) {
        return {
          didSyncCurrent: false,
          didSyncUpcoming: false,
          quotaExceeded: false,
          skippedReason: 'memory_cooldown',
          error: null,
        };
      }
    }
  }

  const shouldSyncCurrent =
    Boolean(options.forceCurrent) ||
    lastCurrentMs === null ||
    nowMs - lastCurrentMs >= CURRENT_POLL_INTERVAL_MS;

  const shouldSyncUpcoming =
    Boolean(options.forceUpcoming) ||
    lastUpcomingMs === null ||
    nowMs - lastUpcomingMs >= UPCOMING_CACHE_TTL_MS;

  if (!shouldSyncCurrent && !shouldSyncUpcoming) {
    return {
      didSyncCurrent: false,
      didSyncUpcoming: false,
      quotaExceeded: false,
      skippedReason: 'cache_fresh',
      error: null,
    };
  }

  syncInFlight = true;
  lastMemorySyncAttemptMs = nowMs;
  let didSyncCurrent = false;
  let didSyncUpcoming = false;
  let hitQuota = false;
  let errMessage: string | null = null;

  const endpoints = resolveCricApiEndpoints();
  try {
    if (shouldSyncCurrent) {
      const res = await fetchCricApiEndpoint(endpoints.currentUrl, apiKey, fetchFn);
      if (res.quotaHit) {
        hitQuota = true;
        errMessage = res.error || 'Daily API quota reached.';
      } else if (!res.ok) {
        errMessage = res.error || 'Failed to sync current matches.';
      } else {
        const normalized = normalizeCricApiMatches(res.json, 'current', nowIso);
        if (normalized.quotaHit) {
          hitQuota = true;
          errMessage = normalized.error;
        } else if (normalized.error) {
          errMessage = normalized.error;
        } else {
          upsertExternalMatches(normalized.items);
          setSyncMeta(META_LAST_CURRENT, nowIso);
          didSyncCurrent = true;
        }
      }
    }

    if (!hitQuota && shouldSyncUpcoming) {
      const mergedUpcoming = new Map<string, ExternalMatch>();
      let upcomingSucceeded = false;

      // 1) Search active/upcoming Sri Lanka & India series and fetch full fixtures from /v1/series_info
      const seriesPayloads: unknown[] = [];
      for (const query of ['Sri Lanka', 'India']) {
        if (hitQuota) break;
        const seriesRes = await fetchCricApiEndpoint(endpoints.seriesUrl, apiKey, fetchFn, {
          offset: '0',
          search: query,
        });
        if (seriesRes.quotaHit) {
          hitQuota = true;
          errMessage = seriesRes.error || 'Daily API quota reached.';
          break;
        }
        if (!seriesRes.ok) continue;
        const statusCheck = isQuotaPayload(seriesRes.json);
        if (statusCheck.quotaHit) {
          hitQuota = true;
          errMessage = statusCheck.error;
          break;
        }
        if (!statusCheck.error) {
          seriesPayloads.push(seriesRes.json);
        }
      }

      if (!hitQuota && seriesPayloads.length > 0) {
        const prioritySeriesIds = selectPrioritySeriesIds(seriesPayloads, nowMs);
        for (const seriesId of prioritySeriesIds) {
          if (hitQuota) break;
          const infoRes = await fetchCricApiEndpoint(endpoints.seriesInfoUrl, apiKey, fetchFn, {
            id: seriesId,
          });
          if (infoRes.quotaHit) {
            hitQuota = true;
            errMessage = infoRes.error || 'Daily API quota reached.';
            break;
          }
          if (!infoRes.ok) continue;
          const infoCheck = isQuotaPayload(infoRes.json);
          if (infoCheck.quotaHit) {
            hitQuota = true;
            errMessage = infoCheck.error;
            break;
          }
          if (!infoCheck.error) {
            const items = extractSeriesInfoMatches(infoRes.json, nowIso);
            for (const item of items) {
              mergedUpcoming.set(item.id, item);
            }
            upcomingSucceeded = true;
          }
        }
      }

      // 2) Paginate /v1/matches across offset=0 and offset=25 so fixtures past row 25 are never missed
      for (const offset of ['0', '25']) {
        if (hitQuota) break;
        const pageRes = await fetchCricApiEndpoint(endpoints.upcomingUrl, apiKey, fetchFn, { offset });
        if (pageRes.quotaHit) {
          hitQuota = true;
          errMessage = pageRes.error || 'Daily API quota reached.';
          break;
        }
        if (!pageRes.ok) {
          errMessage = errMessage || pageRes.error || 'Failed to sync upcoming matches.';
          continue;
        }
        const normalized = normalizeCricApiMatches(pageRes.json, 'upcoming', nowIso);
        if (normalized.quotaHit) {
          hitQuota = true;
          errMessage = normalized.error;
          break;
        }
        if (normalized.error) {
          errMessage = errMessage || normalized.error;
          continue;
        }
        for (const item of normalized.items) {
          mergedUpcoming.set(item.id, item);
        }
        upcomingSucceeded = true;
      }

      if (!hitQuota && upcomingSucceeded) {
        const cutoffIso = new Date(nowMs - 6 * 60 * 60 * 1000).toISOString();
        const filtered = Array.from(mergedUpcoming.values())
          .filter((m) => {
            if (m.category === 'upcoming') {
              if (m.matchEnded) return false;
              if (m.dateTimeGMT && m.dateTimeGMT < cutoffIso) return false;
            }
            return true;
          })
          .sort((a, b) => (a.dateTimeGMT || '9999').localeCompare(b.dateTimeGMT || '9999'));

        upsertExternalMatches(filtered);
        pruneExpiredUpcomingMatches(cutoffIso);
        setSyncMeta(META_LAST_UPCOMING, nowIso);
        didSyncUpcoming = true;
      }
    }

    if (hitQuota) {
      quotaExceeded = true;
      setSyncMeta(META_QUOTA_UNTIL, new Date(nowMs + QUOTA_COOLDOWN_MS).toISOString());
      lastError = errMessage;
    } else if (didSyncCurrent || didSyncUpcoming) {
      quotaExceeded = false;
      setSyncMeta(META_QUOTA_UNTIL, '');
      lastError = null;
      broadcastCricketFeed();
    } else if (errMessage) {
      lastError = errMessage;
    }

    return {
      didSyncCurrent,
      didSyncUpcoming,
      quotaExceeded: hitQuota,
      error: errMessage,
    };
  } finally {
    syncInFlight = false;
  }
}

export function startCricketSync(): void {
  // Primary-instance only: skip polling on replica servers (DEMO_SIMULATOR=false)
  if (process.env.DEMO_SIMULATOR === 'false') {
    return;
  }
  const apiKey = process.env.CRICKET_API_KEY?.trim();
  if (!apiKey) {
    return;
  }

  // Cooldown guard: do not re-fetch on server restarts / HMR reloads if SQLite
  // already has synced data newer than 15 minutes.
  const lastCurrentMs = parseTimestampMs(getSyncMeta(META_LAST_CURRENT)?.value);
  const lastUpcomingMs = parseTimestampMs(getSyncMeta(META_LAST_UPCOMING)?.value);
  const nowMs = Date.now();
  const currentFreshOnRestart =
    lastCurrentMs !== null && nowMs - lastCurrentMs < RESTART_COOLDOWN_MS;
  const upcomingFreshOnRestart =
    lastUpcomingMs !== null && nowMs - lastUpcomingMs < UPCOMING_CACHE_TTL_MS;

  if (!currentFreshOnRestart || !upcomingFreshOnRestart) {
    void syncCricketData().catch((err) => {
      lastError = err instanceof Error ? err.message : 'Initial CricAPI sync failed.';
      console.warn('CricAPI initial sync skipped:', lastError);
    });
  } else if (lastCurrentMs !== null) {
    lastMemorySyncAttemptMs = lastCurrentMs;
  }

  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = setInterval(() => {
    void syncCricketData().catch(() => {});
  }, SCHEDULER_TICK_MS);
  schedulerTimer.unref?.();
}

export function stopCricketSync(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
  }
}
