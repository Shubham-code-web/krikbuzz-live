import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  Ball,
  ChatMessage,
  ExternalMatch,
  ExternalMatchCategory,
  ExternalScore,
  ExternalTeamInfo,
  ExtraType,
  InningsSummary,
  LeaderboardEntry,
  Match,
  MatchStatus,
  MatchTeam,
  Prediction,
  PredictionBucket,
  PredictionDistribution,
  User,
  UserRole,
} from '../src/shared/types.ts';
import { computeScorecard, getBucketForRuns, scorePrediction } from '../src/shared/cricket.ts';

const DEFAULT_DB_PATH = path.resolve(process.cwd(), 'data', 'krikbuzz.sqlite');
const DB_PATH = process.env.SQLITE_PATH ? path.resolve(process.env.SQLITE_PATH) : DEFAULT_DB_PATH;

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

function isCorruptDbError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return msg.includes('malformed') || msg.includes('corrupt') || msg.includes('not a database');
}

function quarantineCorruptDb(dbPath: string): void {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${dbPath}${suffix}`;
    if (fs.existsSync(src)) {
      try {
        fs.renameSync(src, `${dbPath}.corrupt-${stamp}${suffix}`);
      } catch {
        try {
          fs.unlinkSync(src);
        } catch {
          // ignore
        }
      }
    }
  }
}

function openHealthyDatabase(dbPath: string): DatabaseSync {
  let instance = new DatabaseSync(dbPath);
  try {
    const check = instance.prepare('PRAGMA quick_check').get() as { quick_check?: string } | undefined;
    if (check && check.quick_check && check.quick_check.toLowerCase() !== 'ok') {
      throw new Error(`SQLite quick_check failed: ${check.quick_check}`);
    }
    return instance;
  } catch (err) {
    try {
      instance.close();
    } catch {
      // ignore close error
    }
    if (isCorruptDbError(err) || String(err).includes('quick_check failed')) {
      console.warn(`SQLite database at ${dbPath} was corrupted; quarantining and recreating cleanly.`);
      quarantineCorruptDb(dbPath);
      instance = new DatabaseSync(dbPath);
      return instance;
    }
    throw err;
  }
}

export const db = openHealthyDatabase(DB_PATH);

// Use DELETE journal mode with busy_timeout so commits land atomically in the single
// SQLite file without -wal/-shm sidecar desync across container restarts or shared mounts.
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = DELETE;
  PRAGMA synchronous = NORMAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('fan', 'admin')) DEFAULT 'fan',
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS matches (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    short_title TEXT NOT NULL,
    format TEXT NOT NULL,
    venue TEXT NOT NULL,
    city TEXT NOT NULL,
    toss TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('live', 'completed', 'upcoming')),
    total_overs INTEGER NOT NULL DEFAULT 20,
    team_a_json TEXT NOT NULL,
    team_b_json TEXT NOT NULL,
    current_cycle INTEGER NOT NULL DEFAULT 1,
    is_demo INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS balls (
    id TEXT PRIMARY KEY,
    match_id TEXT NOT NULL,
    cycle INTEGER NOT NULL DEFAULT 1,
    seq INTEGER NOT NULL,
    innings INTEGER NOT NULL,
    over_num INTEGER NOT NULL,
    ball_in_over INTEGER NOT NULL,
    legal INTEGER NOT NULL,
    runs INTEGER NOT NULL,
    bat_runs INTEGER NOT NULL,
    extra_runs INTEGER NOT NULL,
    extra TEXT NOT NULL,
    wicket INTEGER NOT NULL,
    wicket_type TEXT,
    dismissed_batter TEXT,
    batter TEXT NOT NULL,
    non_striker TEXT NOT NULL,
    bowler TEXT NOT NULL,
    commentary TEXT,
    commentary_source TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(match_id, seq),
    FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
  CREATE INDEX IF NOT EXISTS idx_balls_match_cycle_seq ON balls(match_id, cycle, seq);

  CREATE TABLE IF NOT EXISTS predictions (
    id TEXT PRIMARY KEY,
    match_id TEXT NOT NULL,
    cycle INTEGER NOT NULL DEFAULT 1,
    user_id TEXT NOT NULL,
    innings INTEGER NOT NULL,
    over_num INTEGER NOT NULL,
    bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
    actual_runs INTEGER,
    actual_bucket TEXT,
    points INTEGER,
    scored INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    UNIQUE(match_id, cycle, user_id, innings, over_num),
    FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_predictions_match_lookup ON predictions(match_id, cycle, innings, over_num);

  CREATE TABLE IF NOT EXISTS chat_messages (
    id TEXT PRIMARY KEY,
    match_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    user_role TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages(match_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS innings_summaries (
    id TEXT PRIMARY KEY,
    match_id TEXT NOT NULL,
    cycle INTEGER NOT NULL,
    innings INTEGER NOT NULL,
    headline TEXT NOT NULL,
    highlights_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(match_id, cycle, innings),
    FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    match_id TEXT,
    user_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS match_poll_tallies (
    match_id TEXT NOT NULL,
    option_key TEXT NOT NULL CHECK(option_key IN ('teamA', 'teamB', 'tie')),
    votes INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (match_id, option_key),
    FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS external_matches (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    match_type TEXT NOT NULL,
    status TEXT NOT NULL,
    category TEXT NOT NULL CHECK(category IN ('live', 'recent', 'upcoming')),
    venue TEXT NOT NULL,
    date_time_gmt TEXT,
    start_time_ist TEXT,
    teams_json TEXT NOT NULL,
    team_info_json TEXT NOT NULL,
    score_json TEXT NOT NULL,
    match_started INTEGER NOT NULL DEFAULT 0,
    match_ended INTEGER NOT NULL DEFAULT 0,
    series_id TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_external_matches_category ON external_matches(category, date_time_gmt);

  CREATE TABLE IF NOT EXISTS match_innings (
    match_id TEXT NOT NULL,
    inning_order INTEGER NOT NULL,
    inning_label TEXT NOT NULL,
    runs INTEGER NOT NULL DEFAULT 0,
    wickets INTEGER NOT NULL DEFAULT 0,
    overs REAL NOT NULL DEFAULT 0,
    PRIMARY KEY (match_id, inning_order),
    FOREIGN KEY (match_id) REFERENCES external_matches(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`);

// Ensure non-loginable guest fan row exists for anonymous WS chat FK integrity
db.prepare(
  `INSERT OR IGNORE INTO users (id, email, name, role, password_hash, created_at)
   VALUES ('usr_guest_fan', 'guest@krikbuzz.internal', 'Stadium Fan', 'fan', '!disabled!', ?)`
).run(new Date().toISOString());

function mapMatch(row: Record<string, unknown>): Match {
  return {
    id: String(row.id),
    title: String(row.title),
    shortTitle: String(row.short_title),
    format: String(row.format),
    venue: String(row.venue),
    city: String(row.city),
    toss: String(row.toss),
    status: String(row.status) as MatchStatus,
    totalOvers: Number(row.total_overs),
    teamA: JSON.parse(String(row.team_a_json)) as MatchTeam,
    teamB: JSON.parse(String(row.team_b_json)) as MatchTeam,
    currentCycle: Number(row.current_cycle),
    isDemo: Boolean(row.is_demo),
    updatedAt: String(row.updated_at),
  };
}

function mapBall(row: Record<string, unknown>): Ball {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    seq: Number(row.seq),
    innings: Number(row.innings),
    over: Number(row.over_num),
    ballInOver: Number(row.ball_in_over),
    legal: Boolean(row.legal),
    runs: Number(row.runs),
    batRuns: Number(row.bat_runs),
    extraRuns: Number(row.extra_runs),
    extra: String(row.extra) as ExtraType,
    wicket: Boolean(row.wicket),
    wicketType: row.wicket_type ? String(row.wicket_type) : null,
    dismissedBatter: row.dismissed_batter ? String(row.dismissed_batter) : null,
    batter: String(row.batter),
    nonStriker: String(row.non_striker),
    bowler: String(row.bowler),
    commentary: row.commentary ? String(row.commentary) : null,
    commentarySource: row.commentary_source ? (String(row.commentary_source) as 'gemini' | 'fallback') : null,
    createdAt: String(row.created_at),
  };
}

function mapUser(row: Record<string, unknown>): User {
  return {
    id: String(row.id),
    email: String(row.email),
    name: String(row.name),
    role: String(row.role) as UserRole,
    createdAt: String(row.created_at),
  };
}

function mapPrediction(row: Record<string, unknown>): Prediction {
  return {
    id: String(row.id),
    matchId: String(row.match_id),
    cycle: Number(row.cycle),
    userId: String(row.user_id),
    userName: row.user_name ? String(row.user_name) : undefined,
    innings: Number(row.innings),
    over: Number(row.over_num),
    bucket: String(row.bucket) as PredictionBucket,
    actualRuns: row.actual_runs === null || row.actual_runs === undefined ? null : Number(row.actual_runs),
    actualBucket: row.actual_bucket ? (String(row.actual_bucket) as PredictionBucket) : null,
    points: row.points === null || row.points === undefined ? null : Number(row.points),
    scored: Boolean(row.scored),
    createdAt: String(row.created_at),
  };
}

// Users & Sessions
export function getUserByEmail(email: string): (User & { passwordHash: string }) | null {
  const row = db
    .prepare('SELECT id, email, name, role, password_hash, created_at FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as Record<string, unknown> | undefined;
  if (!row) return null;
  return { ...mapUser(row), passwordHash: String(row.password_hash) };
}

export function getUserById(id: string): User | null {
  const row = db
    .prepare('SELECT id, email, name, role, created_at FROM users WHERE id = ?')
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapUser(row) : null;
}

export function countAdmins(): number {
  const row = db.prepare("SELECT COUNT(*) as cnt FROM users WHERE role = 'admin'").get() as { cnt: number };
  return Number(row.cnt);
}

export function createUser(input: {
  email: string;
  name: string;
  passwordHash: string;
  role: UserRole;
}): User {
  const id = `usr_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  const normalizedEmail = input.email.trim().toLowerCase();
  db.prepare(
    'INSERT INTO users (id, email, name, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).run(id, normalizedEmail, input.name.trim(), input.role, input.passwordHash, createdAt);
  return { id, email: normalizedEmail, name: input.name.trim(), role: input.role, createdAt };
}

export function updateUserPasswordAndRole(id: string, passwordHash: string, role: UserRole): void {
  db.prepare('UPDATE users SET password_hash = ?, role = ? WHERE id = ?').run(passwordHash, role, id);
}

export function createSessionRecord(tokenHash: string, userId: string, ttlMs: number): void {
  const now = new Date();
  const expires = new Date(now.getTime() + ttlMs);
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, userId, now.toISOString(), expires.toISOString());
}

export function getUserBySessionHash(tokenHash: string): User | null {
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.role, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as Record<string, unknown> | undefined;
  if (!row) return null;
  if (new Date(String(row.expires_at)).getTime() < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return mapUser(row);
}

export function deleteSession(tokenHash: string): void {
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

// Matches
export function listMatches(): Match[] {
  const rows = db
    .prepare('SELECT * FROM matches ORDER BY is_demo DESC, updated_at DESC')
    .all() as Array<Record<string, unknown>>;
  return rows.map(mapMatch);
}

export function getMatchById(id: string): Match | null {
  const row = db.prepare('SELECT * FROM matches WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? mapMatch(row) : null;
}

export function bumpMatchCycle(matchId: string): number {
  const now = new Date().toISOString();
  db.prepare('UPDATE matches SET current_cycle = current_cycle + 1, status = ?, updated_at = ? WHERE id = ?').run(
    'live',
    now,
    matchId
  );
  const row = db.prepare('SELECT current_cycle FROM matches WHERE id = ?').get(matchId) as { current_cycle: number };
  return Number(row.current_cycle);
}

export function updateMatchStatus(matchId: string, status: MatchStatus): void {
  db.prepare('UPDATE matches SET status = ?, updated_at = ? WHERE id = ?').run(
    status,
    new Date().toISOString(),
    matchId
  );
}

// Balls
export function getLatestSeq(matchId: string): number {
  const row = db.prepare('SELECT COALESCE(MAX(seq), 0) as max_seq FROM balls WHERE match_id = ?').get(matchId) as {
    max_seq: number;
  };
  return Number(row.max_seq);
}

export function getBallsSince(matchId: string, sinceSeq: number): Ball[] {
  const rows = db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
    .all(matchId, sinceSeq) as Array<Record<string, unknown>>;
  return rows.map(mapBall);
}

export function getCycleBalls(matchId: string, cycle: number): Ball[] {
  const rows = db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
    .all(matchId, cycle) as Array<Record<string, unknown>>;
  return rows.map(mapBall);
}

export function insertBall(
  input: Omit<Ball, 'id' | 'seq' | 'createdAt'>
): Ball {
  const now = new Date().toISOString();
  const id = `ball_${crypto.randomUUID()}`;

  db.exec('BEGIN IMMEDIATE');
  try {
    const seqRow = db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 as next_seq FROM balls WHERE match_id = ?')
      .get(input.matchId) as { next_seq: number };
    const seq = Number(seqRow.next_seq);

    db.prepare(
      `INSERT INTO balls (
        id, match_id, cycle, seq, innings, over_num, ball_in_over, legal,
        runs, bat_runs, extra_runs, extra, wicket, wicket_type, dismissed_batter,
        batter, non_striker, bowler, commentary, commentary_source, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.matchId,
      input.cycle,
      seq,
      input.innings,
      input.over,
      input.ballInOver,
      input.legal ? 1 : 0,
      input.runs,
      input.batRuns,
      input.extraRuns,
      input.extra,
      input.wicket ? 1 : 0,
      input.wicketType,
      input.dismissedBatter,
      input.batter,
      input.nonStriker,
      input.bowler,
      input.commentary,
      input.commentarySource,
      now
    );

    db.prepare('UPDATE matches SET updated_at = ? WHERE id = ?').run(now, input.matchId);
    db.exec('COMMIT');

    return {
      ...input,
      id,
      seq,
      createdAt: now,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function updateBallCommentary(
  matchId: string,
  seq: number,
  commentary: string,
  source: 'gemini' | 'fallback'
): void {
  db.prepare(
    'UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?'
  ).run(commentary, source, matchId, seq);
}

// Predictions & Leaderboard
export function createPrediction(input: {
  matchId: string;
  cycle: number;
  userId: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
}): Prediction {
  const id = `pred_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket, scored, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(id, input.matchId, input.cycle, input.userId, input.innings, input.over, input.bucket, createdAt);

  return {
    id,
    matchId: input.matchId,
    cycle: input.cycle,
    userId: input.userId,
    innings: input.innings,
    over: input.over,
    bucket: input.bucket,
    actualRuns: null,
    actualBucket: null,
    points: null,
    scored: false,
    createdAt,
  };
}

export function getUserPredictions(matchId: string, cycle: number, userId: string): Prediction[] {
  const rows = db
    .prepare(
      `SELECT * FROM predictions
       WHERE match_id = ? AND cycle = ? AND user_id = ?
       ORDER BY innings DESC, over_num DESC`
    )
    .all(matchId, cycle, userId) as Array<Record<string, unknown>>;
  return rows.map(mapPrediction);
}

export function getPredictionDistribution(
  matchId: string,
  cycle: number,
  innings: number,
  over: number
): PredictionDistribution {
  const rows = db
    .prepare(
      `SELECT bucket, COUNT(*) as cnt
       FROM predictions
       WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ?
       GROUP BY bucket`
    )
    .all(matchId, cycle, innings, over) as Array<{ bucket: PredictionBucket; cnt: number }>;

  const counts: Record<PredictionBucket, number> = { '0-5': 0, '6-10': 0, '11+': 0 };
  let total = 0;
  for (const r of rows) {
    counts[r.bucket] = Number(r.cnt);
    total += Number(r.cnt);
  }
  return { innings, over, total, counts };
}

export function scorePredictionsForOver(
  matchId: string,
  cycle: number,
  innings: number,
  over: number,
  actualRuns: number
): { scoredCount: number; actualBucket: PredictionBucket } {
  const actualBucket = getBucketForRuns(actualRuns);
  const rows = db
    .prepare(
      `SELECT id, bucket FROM predictions
       WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND scored = 0`
    )
    .all(matchId, cycle, innings, over) as Array<{ id: string; bucket: PredictionBucket }>;

  if (rows.length === 0) {
    return { scoredCount: 0, actualBucket };
  }

  const stmt = db.prepare(
    `UPDATE predictions
     SET actual_runs = ?, actual_bucket = ?, points = ?, scored = 1
     WHERE id = ?`
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of rows) {
      const result = scorePrediction(r.bucket, actualRuns);
      stmt.run(actualRuns, result.actualBucket, result.points, r.id);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  return { scoredCount: rows.length, actualBucket };
}

export function getLeaderboard(matchId: string): LeaderboardEntry[] {
  const rows = db
    .prepare(
      `SELECT
         p.user_id,
         u.name,
         COALESCE(SUM(CASE WHEN p.scored = 1 THEN p.points ELSE 0 END), 0) as points,
         COALESCE(SUM(CASE WHEN p.scored = 1 AND p.points = 10 THEN 1 ELSE 0 END), 0) as exact_hits,
         COALESCE(SUM(CASE WHEN p.scored = 1 AND p.points = 3 THEN 1 ELSE 0 END), 0) as adjacent_hits,
         COUNT(p.id) as total_predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY p.user_id, u.name
       ORDER BY points DESC, exact_hits DESC, adjacent_hits DESC, u.name ASC
       LIMIT 50`
    )
    .all(matchId) as Array<Record<string, unknown>>;

  return rows.map((row, idx) => ({
    rank: idx + 1,
    userId: String(row.user_id),
    name: String(row.name),
    points: Number(row.points),
    exactHits: Number(row.exact_hits),
    adjacentHits: Number(row.adjacent_hits),
    totalPredictions: Number(row.total_predictions),
  }));
}

// Chat
export function createChatMessage(input: {
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
}): ChatMessage {
  const id = `msg_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(id, input.matchId, input.userId, input.userName, input.userRole, input.text, createdAt);

  // Retain only the last 50 chat messages per match
  db.prepare(
    `DELETE FROM chat_messages
     WHERE match_id = ?
       AND id NOT IN (
         SELECT id FROM chat_messages
         WHERE match_id = ?
         ORDER BY created_at DESC
         LIMIT 50
       )`
  ).run(input.matchId, input.matchId);

  return { ...input, id, createdAt };
}

export function getRecentChatMessages(matchId: string, limit = 50): ChatMessage[] {
  const rows = db
    .prepare(
      `SELECT id, match_id, user_id, user_name, user_role, text, created_at
       FROM chat_messages
       WHERE match_id = ?
       ORDER BY created_at DESC
       LIMIT ?`
    )
    .all(matchId, Math.min(limit, 50)) as Array<Record<string, unknown>>;

  return rows.reverse().map((r) => ({
    id: String(r.id),
    matchId: String(r.match_id),
    userId: String(r.user_id),
    userName: String(r.user_name),
    userRole: String(r.user_role) as UserRole,
    text: String(r.text),
    createdAt: String(r.created_at),
  }));
}

// Live Match Poll
export type PollOptionKey = 'teamA' | 'teamB' | 'tie';

export interface PollStateRecord {
  matchId: string;
  question: string;
  total: number;
  options: Record<PollOptionKey, number>;
  percentages: Record<PollOptionKey, number>;
}

export function getPollState(matchId: string): PollStateRecord {
  const rows = db
    .prepare('SELECT option_key, votes FROM match_poll_tallies WHERE match_id = ?')
    .all(matchId) as Array<{ option_key: PollOptionKey; votes: number }>;

  const options: Record<PollOptionKey, number> = { teamA: 0, teamB: 0, tie: 0 };
  for (const r of rows) {
    if (r.option_key === 'teamA' || r.option_key === 'teamB' || r.option_key === 'tie') {
      options[r.option_key] = Number(r.votes);
    }
  }
  const total = options.teamA + options.teamB + options.tie;
  const pct = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

  return {
    matchId,
    question: 'Who will win?',
    total,
    options,
    percentages: {
      teamA: pct(options.teamA),
      teamB: pct(options.teamB),
      tie: pct(options.tie),
    },
  };
}

export function incrementPollVote(matchId: string, option: PollOptionKey): PollStateRecord {
  db.prepare(
    `INSERT INTO match_poll_tallies (match_id, option_key, votes)
     VALUES (?, ?, 1)
     ON CONFLICT(match_id, option_key) DO UPDATE SET votes = votes + 1`
  ).run(matchId, option);
  return getPollState(matchId);
}

// Innings Summaries (G2)
export function saveInningsSummary(input: {
  matchId: string;
  cycle: number;
  innings: number;
  headline: string;
  highlights: string[];
}): InningsSummary {
  const id = `sum_${crypto.randomUUID()}`;
  const createdAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO innings_summaries (id, match_id, cycle, innings, headline, highlights_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(match_id, cycle, innings) DO UPDATE SET
       headline = excluded.headline,
       highlights_json = excluded.highlights_json,
       created_at = excluded.created_at`
  ).run(id, input.matchId, input.cycle, input.innings, input.headline, JSON.stringify(input.highlights), createdAt);

  return {
    id,
    matchId: input.matchId,
    cycle: input.cycle,
    innings: input.innings,
    headline: input.headline,
    highlights: input.highlights,
    createdAt,
  };
}

export function getInningsSummaries(matchId: string, cycle: number): InningsSummary[] {
  const rows = db
    .prepare(
      `SELECT * FROM innings_summaries
       WHERE match_id = ? AND cycle = ?
       ORDER BY innings ASC`
    )
    .all(matchId, cycle) as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    matchId: String(r.match_id),
    cycle: Number(r.cycle),
    innings: Number(r.innings),
    headline: String(r.headline),
    highlights: JSON.parse(String(r.highlights_json)) as string[],
    createdAt: String(r.created_at),
  }));
}

// Seed initial matches cleanly on first boot
export function seedDatabase(): void {
  const existingDemo = getMatchById('demo');
  if (!existingDemo) {
    const teamA: MatchTeam = {
      code: 'IND',
      name: 'India',
      color: '#1d4ed8',
      players: [
        'Rohit Sharma',
        'Yashasvi Jaiswal',
        'Virat Kohli',
        'Suryakumar Yadav',
        'Rishabh Pant',
        'Hardik Pandya',
        'Ravindra Jadeja',
        'Axar Patel',
        'Jasprit Bumrah',
        'Arshdeep Singh',
        'Kuldeep Yadav',
      ],
      bowlers: ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'],
    };

    const teamB: MatchTeam = {
      code: 'AUS',
      name: 'Australia',
      color: '#b45309',
      players: [
        'Travis Head',
        'David Warner',
        'Mitchell Marsh',
        'Glenn Maxwell',
        'Marcus Stoinis',
        'Tim David',
        'Matthew Wade',
        'Pat Cummins',
        'Mitchell Starc',
        'Adam Zampa',
        'Josh Hazlewood',
      ],
      bowlers: ['Mitchell Starc', 'Josh Hazlewood', 'Pat Cummins', 'Adam Zampa', 'Glenn Maxwell'],
    };

    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO matches (
        id, title, short_title, format, venue, city, toss, status, total_overs,
        team_a_json, team_b_json, current_cycle, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, ?)`
    ).run(
      'demo',
      'India vs Australia — 3rd T20I',
      'IND vs AUS',
      'T20I · 20 Overs',
      'Wankhede Stadium',
      'Mumbai',
      'India won the toss and elected to bat',
      'live',
      20,
      JSON.stringify(teamA),
      JSON.stringify(teamB),
      now
    );

    // Seed opening 18 deliveries (3 completed overs) so first visit opens right in the action
    const openingScript: Array<{
      batRuns: number;
      extra: ExtraType;
      extraRuns: number;
      wicket: boolean;
      wicketType: string | null;
      batter: string;
      nonStriker: string;
      bowler: string;
      commentary: string;
    }> = [
      { batRuns: 0, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Yashasvi Jaiswal', bowler: 'Mitchell Starc', commentary: 'Good length on off stump, Rohit blocks solidly toward mid-off.' },
      { batRuns: 4, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Yashasvi Jaiswal', bowler: 'Mitchell Starc', commentary: 'FOUR! Short and wide, Rohit cuts cleanly behind point to open his account.' },
      { batRuns: 1, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Yashasvi Jaiswal', bowler: 'Mitchell Starc', commentary: 'Tucked off the pads to fine leg for a crisp single.' },
      { batRuns: 6, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Mitchell Starc', commentary: 'SIX! Jaiswal flicks off his hip and sends it soaring into the second tier.' },
      { batRuns: 0, extra: 'wide', extraRuns: 1, wicket: false, wicketType: null, batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Mitchell Starc', commentary: 'Way outside off stump, umpire signals wide — extra run for India.' },
      { batRuns: 0, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Mitchell Starc', commentary: 'Back of a length, Jaiswal defends back down the pitch.' },
      { batRuns: 1, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Mitchell Starc', commentary: 'Worked gently to deep square leg to finish a productive opening over.' },
      { batRuns: 0, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Josh Hazlewood', commentary: 'Tight channel from Hazlewood, beaten past the outside edge.' },
      { batRuns: 4, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Josh Hazlewood', commentary: 'FOUR! Crisp cover drive off the front foot racing across the fast outfield.' },
      { batRuns: 0, extra: 'none', extraRuns: 0, wicket: true, wicketType: 'caught', batter: 'Yashasvi Jaiswal', nonStriker: 'Rohit Sharma', bowler: 'Josh Hazlewood', commentary: 'OUT! Hazlewood gets extra bounce and Jaiswal edges straight to slip.' },
      { batRuns: 1, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Virat Kohli', nonStriker: 'Rohit Sharma', bowler: 'Josh Hazlewood', commentary: 'Kohli is off the mark immediately with a firm push toward mid-on.' },
      { batRuns: 2, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Virat Kohli', bowler: 'Josh Hazlewood', commentary: 'Excellent running between the wickets through the vacant mid-wicket pocket.' },
      { batRuns: 0, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Virat Kohli', bowler: 'Josh Hazlewood', commentary: 'Watchful leave outside off to close a sharp second over.' },
      { batRuns: 4, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Virat Kohli', nonStriker: 'Rohit Sharma', bowler: 'Pat Cummins', commentary: 'FOUR! Trademark Kohli wrist work flicking Cummins past square leg.' },
      { batRuns: 1, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Virat Kohli', nonStriker: 'Rohit Sharma', bowler: 'Pat Cummins', commentary: 'Guided softly down to third man to rotate strike.' },
      { batRuns: 0, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Virat Kohli', bowler: 'Pat Cummins', commentary: 'Hard length hits the splice, drops dead beside the pitch.' },
      { batRuns: 1, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Rohit Sharma', nonStriker: 'Virat Kohli', bowler: 'Pat Cummins', commentary: 'Tapped into the off side for a quick single.' },
      { batRuns: 2, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Virat Kohli', nonStriker: 'Rohit Sharma', bowler: 'Pat Cummins', commentary: 'Punched through extra cover; Warner dives to save two.' },
      { batRuns: 1, extra: 'none', extraRuns: 0, wicket: false, wicketType: null, batter: 'Virat Kohli', nonStriker: 'Rohit Sharma', bowler: 'Pat Cummins', commentary: 'Single to long-on — 3 overs complete with India at 29/1.' },
    ];

    let legalInOver = 0;
    let overNum = 1;
    for (const s of openingScript) {
      const legal = s.extra !== 'wide' && s.extra !== 'noball';
      if (legal) legalInOver += 1;
      insertBall({
        matchId: 'demo',
        cycle: 1,
        innings: 1,
        over: overNum,
        ballInOver: legal ? legalInOver : legalInOver,
        legal,
        runs: s.batRuns + s.extraRuns,
        batRuns: s.batRuns,
        extraRuns: s.extraRuns,
        extra: s.extra,
        wicket: s.wicket,
        wicketType: s.wicketType,
        dismissedBatter: s.wicket ? s.batter : null,
        batter: s.batter,
        nonStriker: s.nonStriker,
        bowler: s.bowler,
        commentary: s.commentary,
        commentarySource: 'fallback',
      });
      if (legalInOver === 6) {
        overNum += 1;
        legalInOver = 0;
      }
    }
  }

  // Secondary completed showcase match so the fixture strip feels authentic
  const existingClassic = getMatchById('classic-mi-csk');
  if (!existingClassic) {
    const mi: MatchTeam = {
      code: 'MI',
      name: 'Mumbai',
      color: '#0284c7',
      players: ['Rohit Sharma', 'Ishan Kishan', 'Suryakumar Yadav', 'Tilak Varma', 'Hardik Pandya', 'Tim David', 'Jasprit Bumrah', 'Piyush Chawla', 'Gerald Coetzee', 'Akash Madhwal', 'Nuwan Thushara'],
      bowlers: ['Jasprit Bumrah', 'Gerald Coetzee', 'Hardik Pandya', 'Piyush Chawla', 'Akash Madhwal'],
    };
    const csk: MatchTeam = {
      code: 'CSK',
      name: 'Chennai',
      color: '#ca8a04',
      players: ['Ruturaj Gaikwad', 'Devon Conway', 'Ajinkya Rahane', 'Shivam Dube', 'Ravindra Jadeja', 'MS Dhoni', 'Deepak Chahar', 'Matheesha Pathirana', 'Tushar Deshpande', 'Maheesh Theekshana', 'Shardul Thakur'],
      bowlers: ['Deepak Chahar', 'Tushar Deshpande', 'Ravindra Jadeja', 'Matheesha Pathirana', 'Shardul Thakur'],
    };
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO matches (
        id, title, short_title, format, venue, city, toss, status, total_overs,
        team_a_json, team_b_json, current_cycle, is_demo, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?)`
    ).run(
      'classic-mi-csk',
      'Mumbai vs Chennai — Super Over Special',
      'MI vs CSK',
      'T20 · 2 Overs',
      'MA Chidambaram Stadium',
      'Chennai',
      'Chennai won the toss and elected to bowl',
      'completed',
      2,
      JSON.stringify(mi),
      JSON.stringify(csk),
      now
    );

    const classicBalls: Array<Omit<Ball, 'id' | 'seq' | 'createdAt'>> = [
      // Innings 1 (2 overs)
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 1, ballInOver: 1, legal: true, runs: 4, batRuns: 4, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Rohit Sharma', nonStriker: 'Ishan Kishan', bowler: 'Deepak Chahar', commentary: 'FOUR! Rohit drives elegantly through extra cover.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 1, ballInOver: 2, legal: true, runs: 6, batRuns: 6, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Rohit Sharma', nonStriker: 'Ishan Kishan', bowler: 'Deepak Chahar', commentary: 'SIX! Trademark pull over deep backward square leg.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 1, ballInOver: 3, legal: true, runs: 1, batRuns: 1, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Rohit Sharma', nonStriker: 'Ishan Kishan', bowler: 'Deepak Chahar', commentary: 'Worked to long-on for a single.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 1, ballInOver: 4, legal: true, runs: 0, batRuns: 0, extraRuns: 0, extra: 'none', wicket: true, wicketType: 'bowled', dismissedBatter: 'Ishan Kishan', batter: 'Ishan Kishan', nonStriker: 'Rohit Sharma', bowler: 'Deepak Chahar', commentary: 'OUT! Chahar clips the top of off stump with a peach.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 1, ballInOver: 5, legal: true, runs: 4, batRuns: 4, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Suryakumar Yadav', nonStriker: 'Rohit Sharma', bowler: 'Deepak Chahar', commentary: 'FOUR! Swept behind square with uncanny precision.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 1, ballInOver: 6, legal: true, runs: 1, batRuns: 1, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Suryakumar Yadav', nonStriker: 'Rohit Sharma', bowler: 'Deepak Chahar', commentary: 'Single to deep point ends a lively over.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 2, ballInOver: 1, legal: true, runs: 2, batRuns: 2, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Rohit Sharma', nonStriker: 'Suryakumar Yadav', bowler: 'Matheesha Pathirana', commentary: 'Two runs clipped wide of deep square.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 2, ballInOver: 2, legal: true, runs: 1, batRuns: 1, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Rohit Sharma', nonStriker: 'Suryakumar Yadav', bowler: 'Matheesha Pathirana', commentary: 'Yorker dug out to mid-off.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 2, ballInOver: 3, legal: true, runs: 6, batRuns: 6, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Suryakumar Yadav', nonStriker: 'Rohit Sharma', bowler: 'Matheesha Pathirana', commentary: 'SIX! Scooped straight over fine leg!', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 2, ballInOver: 4, legal: true, runs: 0, batRuns: 0, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Suryakumar Yadav', nonStriker: 'Rohit Sharma', bowler: 'Matheesha Pathirana', commentary: 'Dot ball — slingy slower ball fools him.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 2, ballInOver: 5, legal: true, runs: 4, batRuns: 4, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Suryakumar Yadav', nonStriker: 'Rohit Sharma', bowler: 'Matheesha Pathirana', commentary: 'FOUR! Inside-out loft over extra cover.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 1, over: 2, ballInOver: 6, legal: true, runs: 2, batRuns: 2, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Suryakumar Yadav', nonStriker: 'Rohit Sharma', bowler: 'Matheesha Pathirana', commentary: 'Two to finish — Mumbai set 32 to win.', commentarySource: 'fallback' },
      // Innings 2 (chase)
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 1, ballInOver: 1, legal: true, runs: 4, batRuns: 4, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Ruturaj Gaikwad', nonStriker: 'Devon Conway', bowler: 'Jasprit Bumrah', commentary: 'FOUR! Gaikwad times a straight drive past Bumrah.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 1, ballInOver: 2, legal: true, runs: 0, batRuns: 0, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Ruturaj Gaikwad', nonStriker: 'Devon Conway', bowler: 'Jasprit Bumrah', commentary: 'Seaming back sharply, defended carefully.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 1, ballInOver: 3, legal: true, runs: 1, batRuns: 1, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Ruturaj Gaikwad', nonStriker: 'Devon Conway', bowler: 'Jasprit Bumrah', commentary: 'Single tucked to mid-wicket.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 1, ballInOver: 4, legal: true, runs: 6, batRuns: 6, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Devon Conway', nonStriker: 'Ruturaj Gaikwad', bowler: 'Jasprit Bumrah', commentary: 'SIX! Clean loft over long-off.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 1, ballInOver: 5, legal: true, runs: 2, batRuns: 2, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Devon Conway', nonStriker: 'Ruturaj Gaikwad', bowler: 'Jasprit Bumrah', commentary: 'Steered into deep backward point for a brace.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 1, ballInOver: 6, legal: true, runs: 1, batRuns: 1, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Devon Conway', nonStriker: 'Ruturaj Gaikwad', bowler: 'Jasprit Bumrah', commentary: '14 from the first over, 18 needed off 6 balls.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 2, ballInOver: 1, legal: true, runs: 6, batRuns: 6, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'Ruturaj Gaikwad', nonStriker: 'Devon Conway', bowler: 'Hardik Pandya', commentary: 'SIX! Smashed over cow corner!', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 2, ballInOver: 2, legal: true, runs: 0, batRuns: 0, extraRuns: 0, extra: 'none', wicket: true, wicketType: 'caught', dismissedBatter: 'Ruturaj Gaikwad', batter: 'Ruturaj Gaikwad', nonStriker: 'Devon Conway', bowler: 'Hardik Pandya', commentary: 'OUT! Hardik strikes back with a sharp catch at deep mid-wicket.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 2, ballInOver: 3, legal: true, runs: 4, batRuns: 4, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'MS Dhoni', nonStriker: 'Devon Conway', bowler: 'Hardik Pandya', commentary: 'FOUR! Dhoni muscles it through mid-off!', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 2, ballInOver: 4, legal: true, runs: 2, batRuns: 2, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'MS Dhoni', nonStriker: 'Devon Conway', bowler: 'Hardik Pandya', commentary: 'Rapid running keeps Chennai ahead.', commentarySource: 'fallback' },
      { matchId: 'classic-mi-csk', cycle: 1, innings: 2, over: 2, ballInOver: 5, legal: true, runs: 6, batRuns: 6, extraRuns: 0, extra: 'none', wicket: false, wicketType: null, dismissedBatter: null, batter: 'MS Dhoni', nonStriker: 'Devon Conway', bowler: 'Hardik Pandya', commentary: 'SIX! Helicopter finish over long-on — Chennai win with a ball to spare!', commentarySource: 'fallback' },
    ];
    for (const cb of classicBalls) insertBall(cb);
    saveInningsSummary({
      matchId: 'classic-mi-csk',
      cycle: 1,
      innings: 1,
      headline: 'Suryakumar and Rohit power Mumbai to 31/1 in 2 overs',
      highlights: [
        'Suryakumar Yadav hammered 17* off 7 balls including a trademark scoop six.',
        'Deepak Chahar bowled Ishan Kishan with a sharp in-swinger in the opening over.',
        'Mumbai scored 16 in the first over and 15 in the second to set a target of 32.',
      ],
    });
    saveInningsSummary({
      matchId: 'classic-mi-csk',
      cycle: 1,
      innings: 2,
      headline: 'MS Dhoni finishes in style to seal a 9-wicket thriller',
      highlights: [
        'MS Dhoni struck 12* off 3 balls including the winning six over long-on.',
        'Ruturaj Gaikwad added 11 off 5 before falling to Hardik Pandya.',
        'Chennai chased 32 with 1 delivery to spare at Chepauk.',
      ],
    });
  }
}

export function getFullMatchScorecard(matchId: string) {
  const match = getMatchById(matchId);
  if (!match) return null;
  const cycleBalls = getCycleBalls(matchId, match.currentCycle);
  const scorecard = computeScorecard(match, cycleBalls);
  return { match, cycleBalls, scorecard };
}

// Push Subscriptions
export interface StoredPushSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
  matchId: string | null;
  userId: string | null;
  createdAt: string;
}

export function savePushSubscription(input: {
  endpoint: string;
  p256dh: string;
  auth: string;
  matchId: string | null;
  userId: string | null;
}): void {
  db.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, match_id, user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       p256dh = excluded.p256dh,
       auth = excluded.auth,
       match_id = excluded.match_id,
       user_id = excluded.user_id`
  ).run(input.endpoint, input.p256dh, input.auth, input.matchId, input.userId, new Date().toISOString());
}

export function deletePushSubscription(endpoint: string): void {
  db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
}

export function listPushSubscriptions(matchId?: string): StoredPushSubscription[] {
  const rows = matchId
    ? (db
        .prepare(
          'SELECT endpoint, p256dh, auth, match_id, user_id, created_at FROM push_subscriptions WHERE match_id IS NULL OR match_id = ?'
        )
        .all(matchId) as Array<Record<string, unknown>>)
    : (db
        .prepare('SELECT endpoint, p256dh, auth, match_id, user_id, created_at FROM push_subscriptions')
        .all() as Array<Record<string, unknown>>);

  return rows.map((r) => ({
    endpoint: String(r.endpoint),
    p256dh: String(r.p256dh),
    auth: String(r.auth),
    matchId: r.match_id ? String(r.match_id) : null,
    userId: r.user_id ? String(r.user_id) : null,
    createdAt: String(r.created_at),
  }));
}

// External CricAPI Matches, Normalized match_innings & Sync Metadata
export function isIndiaSriLankaMatch(match: { name?: string; teams?: string[] }): boolean {
  const haystack = [match.name || '', ...(match.teams || [])].join(' ');
  return /india/i.test(haystack) && /sri lanka/i.test(haystack);
}

function hydrateMatchInningsFromExisting(): void {
  try {
    const countRow = db.prepare('SELECT COUNT(*) AS c FROM match_innings').get() as { c?: number } | undefined;
    if ((countRow?.c ?? 0) > 0) return;
    const rows = db
      .prepare("SELECT id, score_json FROM external_matches WHERE score_json IS NOT NULL AND score_json != '[]'")
      .all() as Array<{ id: string; score_json: string }>;
    if (rows.length === 0) return;
    const insertInning = db.prepare(
      `INSERT OR IGNORE INTO match_innings (match_id, inning_order, inning_label, runs, wickets, overs)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const r of rows) {
        const scores = JSON.parse(String(r.score_json)) as ExternalScore[];
        if (!Array.isArray(scores)) continue;
        scores.forEach((inn, idx) => {
          insertInning.run(
            String(r.id),
            idx + 1,
            typeof inn.inning === 'string' && inn.inning.trim() ? inn.inning.trim() : `Innings ${idx + 1}`,
            typeof inn.r === 'number' && Number.isFinite(inn.r) ? inn.r : 0,
            typeof inn.w === 'number' && Number.isFinite(inn.w) ? inn.w : 0,
            typeof inn.o === 'number' && Number.isFinite(inn.o) ? inn.o : 0
          );
        });
      }
      db.exec('COMMIT');
    } catch {
      db.exec('ROLLBACK');
    }
  } catch {
    // ignore backfill parse issues
  }
}

hydrateMatchInningsFromExisting();

function attachNormalizedInnings(rows: Array<Record<string, unknown>>): ExternalMatch[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => String(r.id));
  const placeholders = ids.map(() => '?').join(',');
  const inningRows = db
    .prepare(
      `SELECT match_id, inning_order, inning_label, runs, wickets, overs
       FROM match_innings
       WHERE match_id IN (${placeholders})
       ORDER BY match_id, inning_order ASC`
    )
    .all(...ids) as Array<{
      match_id: string;
      inning_order: number;
      inning_label: string;
      runs: number;
      wickets: number;
      overs: number;
    }>;

  const inningsByMatch = new Map<string, ExternalScore[]>();
  for (const ir of inningRows) {
    const mid = String(ir.match_id);
    const list = inningsByMatch.get(mid) || [];
    list.push({
      r: Number(ir.runs) || 0,
      w: Number(ir.wickets) || 0,
      o: Number(ir.overs) || 0,
      inning: String(ir.inning_label),
    });
    inningsByMatch.set(mid, list);
  }

  return rows.map((row) => {
    const mapped = mapExternalMatch(row);
    const joined = inningsByMatch.get(mapped.id);
    if (joined && joined.length > 0) {
      mapped.score = joined;
    }
    return mapped;
  });
}

function mapExternalMatch(row: Record<string, unknown>): ExternalMatch {
  return {
    id: String(row.id),
    name: String(row.name),
    matchType: String(row.match_type),
    status: String(row.status),
    category: String(row.category) as ExternalMatchCategory,
    venue: String(row.venue),
    dateTimeGMT: row.date_time_gmt ? String(row.date_time_gmt) : null,
    startTimeIST: row.start_time_ist ? String(row.start_time_ist) : null,
    teams: JSON.parse(String(row.teams_json)) as string[],
    teamInfo: JSON.parse(String(row.team_info_json)) as ExternalTeamInfo[],
    score: JSON.parse(String(row.score_json)) as ExternalScore[],
    matchStarted: Boolean(row.match_started),
    matchEnded: Boolean(row.match_ended),
    seriesId: row.series_id ? String(row.series_id) : null,
    updatedAt: String(row.updated_at),
  };
}

export function upsertExternalMatches(items: ExternalMatch[]): void {
  if (items.length === 0) return;
  const stmt = db.prepare(
    `INSERT INTO external_matches (
      id, name, match_type, status, category, venue, date_time_gmt, start_time_ist,
      teams_json, team_info_json, score_json, match_started, match_ended, series_id, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      match_type = excluded.match_type,
      status = excluded.status,
      category = excluded.category,
      venue = excluded.venue,
      date_time_gmt = excluded.date_time_gmt,
      start_time_ist = excluded.start_time_ist,
      teams_json = excluded.teams_json,
      team_info_json = excluded.team_info_json,
      score_json = excluded.score_json,
      match_started = excluded.match_started,
      match_ended = excluded.match_ended,
      series_id = excluded.series_id,
      updated_at = excluded.updated_at`
  );
  const upsertInning = db.prepare(
    `INSERT INTO match_innings (match_id, inning_order, inning_label, runs, wickets, overs)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(match_id, inning_order) DO UPDATE SET
       inning_label = excluded.inning_label,
       runs = excluded.runs,
       wickets = excluded.wickets,
       overs = excluded.overs`
  );

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const m of items) {
      stmt.run(
        m.id,
        m.name,
        m.matchType,
        m.status,
        m.category,
        m.venue,
        m.dateTimeGMT,
        m.startTimeIST,
        JSON.stringify(m.teams),
        JSON.stringify(m.teamInfo),
        JSON.stringify(m.score),
        m.matchStarted ? 1 : 0,
        m.matchEnded ? 1 : 0,
        m.seriesId,
        m.updatedAt
      );
      (m.score ?? []).forEach((inn, idx) => {
        upsertInning.run(
          m.id,
          idx + 1,
          inn.inning || `Innings ${idx + 1}`,
          inn.r ?? 0,
          inn.w ?? 0,
          inn.o ?? 0
        );
      });
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function pruneExpiredUpcomingMatches(cutoffIso: string): number {
  const result = db
    .prepare(
      `DELETE FROM external_matches
       WHERE category = 'upcoming'
         AND (match_ended = 1 OR (date_time_gmt IS NOT NULL AND date_time_gmt < ?))`
    )
    .run(cutoffIso);
  return Number(result.changes ?? 0);
}

export function listExternalMatches(category?: ExternalMatchCategory): ExternalMatch[] {
  if (category === 'upcoming') {
    const cutoffIso = new Date(Date.now() - 6 * 60 * 60 * 1000).toISOString();
    const rows = db
      .prepare(
        `SELECT * FROM external_matches
         WHERE (category = 'upcoming' OR lower(status) = 'upcoming')
           AND match_ended = 0
           AND (date_time_gmt IS NULL OR date_time_gmt >= ?)
         ORDER BY COALESCE(date_time_gmt, '9999') ASC
         LIMIT 100`
      )
      .all(cutoffIso) as Array<Record<string, unknown>>;
    return attachNormalizedInnings(rows);
  }
  if (category) {
    const rows = db
      .prepare(
        `SELECT * FROM external_matches
         WHERE category = ?
         ORDER BY updated_at DESC, COALESCE(date_time_gmt, '9999') ASC
         LIMIT 40`
      )
      .all(category) as Array<Record<string, unknown>>;
    return attachNormalizedInnings(rows);
  }
  const rows = db
    .prepare(
      `SELECT * FROM external_matches
       ORDER BY
         CASE category WHEN 'live' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,
         COALESCE(date_time_gmt, '9999') ASC
       LIMIT 100`
    )
    .all() as Array<Record<string, unknown>>;
  return attachNormalizedInnings(rows);
}

export function getSyncMeta(key: string): { value: string; updatedAt: string } | null {
  const row = db
    .prepare('SELECT value, updated_at FROM sync_meta WHERE key = ?')
    .get(key) as { value: string; updated_at: string } | undefined;
  return row ? { value: row.value, updatedAt: row.updated_at } : null;
}

export function setSyncMeta(key: string, value: string): void {
  db.prepare(
    `INSERT INTO sync_meta (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`
  ).run(key, value, new Date().toISOString());
}

export function closeDatabase(): void {
  try {
    db.close();
  } catch {
    // ignore if already closed
  }
}
