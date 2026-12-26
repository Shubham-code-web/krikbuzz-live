# Krikbuzz Live — Architecture

## System Diagram

```text
                       +-----------------------------------+
                       |  React 19 + Vite SPA (Mobile 1st) |
                       |  Scoreboard · Feed · Graphs · PWA |
                       +----------------+------------------+
                                        |
                    HTTPS REST (/api/*) | WSS (/ws?matchId&since)
                                        v
+-----------------------------------------------------------------------+
|                    Node.js + Express + ws Server                      |
|                                                                       |
|  +-----------------+   +-------------------+   +-------------------+  |
|  | Auth & Roles    |   | Match & Fan API   |   | WebSocket Hub     |  |
|  | scrypt + SHA256 |   | balls, scorecard  |   | replay-before-    |  |
|  | Bearer sessions |   | predictions, chat |   | live fan-out      |  |
|  +--------+--------+   | poll, ask, sync   |   +---------+---------+  |
|           |            +---------+---------+             |            |
|           |                      |                       |            |
|  +--------+----------------------+-----------------------+---------+  |
|  |                   server/db.ts (node:sqlite)                    |  |
|  |   Single-file atomic journal_mode=DELETE + corruption recovery  |  |
|  +-----------------------------------------------------------------+  |
|                                                                       |
|  Background Workers (primary instance, DEMO_SIMULATOR != "false"):    |
|  - Ball Simulator (server/simulator.ts) -> drives `demo` every ~2.8s  |
|  - CricketData.org Sync (server/cricketSync.ts) -> 20m/6h/15m guard   |
|  - AI Analyst (server/aiAnalyst.ts, server/ai.ts) -> Gemini + fallback|
|  - Web Push (server/push.ts) -> VAPID wicket alerts                   |
+-----------------------------------+-----------------------------------+
                                    |
                    Optional pub/sub| (REDIS_URL)
                                    v
                       +-------------------------+
                       | Redis 7 (`krikbuzz:     |
                       | events` channel)        |
                       +-------------------------+
```

External services (all optional and strictly server-side):
- **Gemini API (`GEMINI_API_KEY`)**: Async ball commentary, live win probability, chat moderation, grounded Q&A, innings summaries.
- **CricketData.org / CricAPI (`CRICKET_API_KEY`)**: Live/recent matches (`/v1/currentMatches`) and upcoming fixtures (`/v1/series` → `/v1/series_info` + paginated `/v1/matches`).
- **Web Push (`VAPID_*`)**: Background wicket notifications for subscribed browsers/PWAs.

---

## Core Realtime Flows

### 1. Deterministic Replay-Before-Live (`WS /ws?matchId=<id>&since=<seq>`)
1. The client loads the initial match snapshot via `GET /api/matches/:id` and waits until `scorecard.matchId === activeMatchId` before opening `/ws` with `since=<latestSeq>`.
2. On WebSocket connection, the server synchronously reads all persisted deliveries where `seq > since` from SQLite and sends them in strictly ascending `seq` order **before** adding the socket to the live room `Set`.
3. Only after replay completes (plus sending current `scorecard`, `win_probability`, and `poll:vote`), the server registers the socket for live broadcasts.
4. This prevents dropped deliveries and out-of-order replay/live races during reconnects.

### 2. Non-Blocking Ball Delivery Pipeline
1. `simulateSingleBall(matchId)` inserts the next delivery with a unique monotonically increasing `seq` (`UNIQUE(match_id, seq)`). If the `demo` match finishes, `current_cycle` increments while `seq` keeps rising monotonically so replay contracts never break.
2. Fast rule-based fallback commentary and formula-based win probability are computed synchronously and broadcast over `wsHub` in `< 1 ms` (plus Redis pub/sub if configured).
3. If the 6th legal ball completes an over, all predictions for `(match_id, cycle, innings, over_num)` are scored (`10` exact, `3` adjacent, `0` miss) and leaderboard updates broadcast immediately.
4. On wickets, optional VAPID Web Push notifications fire asynchronously.
5. Gemini commentary, AI win probability, and end-of-innings summaries run asynchronously in the background and push upgrade events (`commentary`, `win_probability`, `innings_summary`) without blocking live ball fan-out.

### 3. Quota-Safe External Cricket Sync (`server/cricketSync.ts`)
- Runs only on the primary instance (`DEMO_SIMULATOR !== "false"`).
- **Live scores (`/v1/currentMatches`)**: Polls every **20 minutes** (`1,200,000 ms`).
- **Upcoming fixtures (`/v1/series` + `/v1/series_info` + `/v1/matches`)**: Cached for **6 hours**. Searches both `Sri Lanka` and `India` series, calls `/v1/series_info` for up to 4 priority active series IDs, extracts `data.matchList`, and paginates `/v1/matches` (`offset=0`, `offset=25`).
- **Restart/HMR guard**: Skips startup fetch when SQLite already has synced data newer than **15 minutes** (`cricapi_last_current_sync`) and **6 hours** (`cricapi_last_upcoming_sync`).
- **Quota backoff**: Detects HTTP `429` and payload limit/quota messages, persists `cricapi_quota_cooldown_until` for 1 hour, and falls back smoothly to cached data + `demo` simulator.
- **Classification**: Matches with active scored progress (`r > 0 || w > 0 || o > 0`) are classified as `live` even if CricAPI temporarily leaves `matchStarted: false` (e.g., rain delays). Unstarted fixtures persist with `status = "upcoming"` even when `score` is empty.
- **Bidirectional team matching & persistence**: `saveMatchesToDb()` writes `external_matches` and normalized `match_innings` rows inside one atomic transaction and broadcasts `{ type: "match:update", matchId, status, score }` whenever either `"India vs Sri Lanka"` or `"Sri Lanka vs India"` matches (case-insensitive regex on both team names). All HTTP reads (`GET /api/matches`, `GET /api/cricket/matches`, `GET /api/cricket/upcoming`) join SQLite tables directly (`live` first, `date_time_gmt ASC` next) with zero CricAPI hits per visitor.
- **Persistent disk across restarts**: Mount a persistent volume at `/data` (e.g., Render Persistent Disk, Railway Volume, or Docker volume `krikbuzz_data`) and set `SQLITE_PATH=/data/krikbuzz.sqlite` so stored matches and upcoming fixtures survive redeploys.

---

## Data Model (`server/db.ts` — `node:sqlite`)

All tables live in a single SQLite file (`SQLITE_PATH`, default `./data/krikbuzz.sqlite`) with `PRAGMA journal_mode = DELETE`, `PRAGMA busy_timeout = 5000`, `PRAGMA synchronous = NORMAL`, and `PRAGMA foreign_keys = ON`.

| Table | Primary Key | Key Columns / Constraints | Purpose |
| --- | --- | --- | --- |
| `users` | `id` | `email UNIQUE`, `name`, `role CHECK('fan','admin')`, `password_hash`, `created_at` | Accounts (`usr_guest_fan` reserved non-login row for anonymous WS chat FK integrity) |
| `sessions` | `token_hash` | `user_id FK -> users`, `created_at`, `expires_at` | Revocable Bearer sessions (SHA-256 hash stored, never raw token) |
| `matches` | `id` | `title`, `format`, `venue`, `status CHECK`, `total_overs`, `team_a_json`, `team_b_json`, `current_cycle`, `is_demo` | Local interactive matches (`demo`, `classic-mi-csk`) |
| `balls` | `id` | `UNIQUE(match_id, seq)`, `cycle`, `innings`, `over_num`, `ball_in_over`, `legal`, `runs`, `bat_runs`, `extra_runs`, `extra`, `wicket`, `commentary`, `commentary_source` | Append-only sequenced delivery log for replay and computed scorecards |
| `predictions` | `id` | `UNIQUE(match_id, cycle, user_id, innings, over_num)`, `bucket CHECK('0-5','6-10','11+')`, `actual_runs`, `actual_bucket`, `points`, `scored` | Enforces zero double predictions per over and stores scored results |
| `chat_messages` | `id` | `match_id FK`, `user_id FK`, `user_name`, `user_role`, `text`, `created_at` (`idx_chat_match_time`) | Persistent fan chat messages (latest 50–60 returned per match) |
| `innings_summaries` | `id` | `UNIQUE(match_id, cycle, innings)`, `headline`, `highlights_json` | Generated 3-highlight innings reports |
| `push_subscriptions` | `endpoint` | `p256dh`, `auth`, `match_id`, `user_id`, `created_at` | Browser Web Push subscriptions for wicket alerts |
| `match_poll_tallies` | `(match_id, option_key)` | `option_key CHECK('teamA','teamB','tie')`, `votes` | Persistent live "Who will win?" poll counters |
| `external_matches` | `id` | `name`, `match_type`, `status`, `category CHECK('live','recent','upcoming')`, `venue`, `date_time_gmt`, `start_time_ist`, `teams_json`, `team_info_json`, `score_json`, `match_started`, `match_ended`, `series_id`, `updated_at` | Cached CricketData.org live, recent, and upcoming fixtures |
| `match_innings` | `(match_id, inning_order)` | `match_id FK -> external_matches ON DELETE CASCADE`, `inning_label`, `runs`, `wickets`, `overs` | Normalized innings scores joined onto SQLite match reads (`ORDER BY inning_order ASC`) |
| `sync_meta` | `key` | `value`, `updated_at` | Persistent sync timestamps and quota cooldown metadata |

---

## Design Trade-Offs

| Decision | Chosen Approach | Trade-Off |
| --- | --- | --- |
| Database engine | Built-in `node:sqlite` (`DELETE` journal mode) with startup `quick_check` & quarantine recovery | Zero external DB required to run/test out of the box and avoids `-wal`/`-shm` desync on container restarts; less suited than PostgreSQL for high-write distributed horizontal clusters. |
| Auth tokens | Random opaque Bearer tokens stored hashed (`SHA-256`) in `sessions` + `scrypt` passwords | Immediate server-side revocation on logout and zero JWT secret drift; adds one indexed DB lookup per authenticated request. |
| Realtime transport | Native `ws` with optional Redis pub/sub (`REDIS_URL`) | Tiny overhead, fast 50-client fan-out (< 1s), zero Socket.IO protocol bloat; clients implement explicit reconnect backoff + `since=<seq>` replay. |
| AI commentary latency | Immediate rule-based broadcast + async Gemini upgrade | Guarantees sub-second ball delivery even when LLM latency spikes or quota is exhausted; brief delay before the upgraded AI line replaces the fast baseline. |
| CricAPI quota safety | 20m live poll, 6h upcoming cache, 15m restart guard, capped `series_info` (4 series) | Stays safely inside free-tier 100 hits/day even across restarts; external live scores update at 20m cadence unless an admin clicks **Sync Now**. |
| Scorecards | Computed deterministically from `balls` (`src/shared/cricket.ts`) | Single source of truth eliminates drift between balls, batting/bowling totals, extras, and fall of wickets; slightly more CPU per read than materialized snapshots (negligible for T20 matches). |

---

## Security & Guardrails

- **Secrets isolation**: `GEMINI_API_KEY`, `CRICKET_API_KEY`, and `VAPID_PRIVATE_KEY` are read solely server-side from `process.env` and never logged or sent to the browser.
- **Role & route enforcement**: Public signup always enforces `role: "fan"`. `POST /api/matches/:id/simulate` and `POST /api/matches/sync` require server-verified `admin` Bearer tokens (`401`/`403` otherwise).
- **Rate limits & moderation**: Chat enforces 5 messages / 10s per user (HTTP `429` / WS `chat:error`) plus profanity filtering and Gemini moderation (HTTP `422`). `/ask` is rate-limited per IP (25/min).
- **Input & SQL safety**: All SQLite statements are parameterized; external logo URLs are sanitized (`http`/`https` only, blocking localhost/loopback/metadata hosts).
- **Grounded AI**: `/api/matches/:id/ask` instructs the model to answer exclusively from computed match state and refuse speculative/off-match questions.

---

## Frontend UX, Accessibility & Verification

- **Ask the Match starter chips & voice input (`src/components/AskMatchPanel.tsx`)**: Four quick-tap starter chips (*"Who is the top scorer?"*, *"Who has taken the most wickets?"*, *"What is the current run rate?"*, and an intentional unanswerable refusal prompt *"Who will win tomorrow?"*) let fans test grounded Q&A instantly alongside optional Web Speech API voice input. Every answer shows `asOfSeq` grounding.
- **ARIA accessibility across live views**:
  - Descriptive `aria-label` attributes on icon-only/compact controls (alerts toggle, install, Sync Now, Sign Out, Ask voice/submit, chat send, modal close, operator controls) with decorative icons marked `aria-hidden="true"`.
  - Recent Balls and Over Breakdown strips expose `role="list"`/`role="listitem"` with full delivery descriptions (`describeBallForA11y`) while hiding shorthand glyphs from screen readers; React keys include `cycle-innings-over` merged via a `Map` to prevent duplicate-key warnings.
  - Expandable Scorecard toggles pair `aria-expanded` with `aria-controls` and a labelled `role="region"` panel.
  - Prediction bucket buttons (`0-5`, `6-10`, `11+`) and innings switchers expose `aria-pressed`; navigation/tabs expose `aria-current`; live scoreboard score/overs, event banners, and ball-by-ball commentary announce updates atomically inside `aria-live="polite"` regions.
- **Expanded test coverage**:
  - `tests/cricket.test.ts` (`npm test`, 18 tests): legal-ball overs and extras, duplicate (`UNIQUE`) and post-first-ball prediction rejection (including illegal wides, innings-2 start, all-out, invalid overs), full `0-5`/`6-10`/`11+` boundary scoring matrix (`10`/`3`/`0`) with idempotent SQLite persistence, deterministic innings summary fallback when `GEMINI_API_KEY` is unset, and offline mocked CricAPI sync/quota/URL guards.
  - `tests/contract.test.ts` (`npm run test:contract`, 13 tests): signup always assigns `role: "fan"` across escalation attempts, `simulate` enforces `401` (unauth/invalid Bearer) and `403` (fan), chat enforces `422` moderation and exact 5-per-10s rate limits (`429` + `Retry-After` + per-fan isolation), plus 50-client WS fan-out (< 1s) and ordered replay.

---

## Troubleshooting

- **Node.js 22+ (`node:sqlite`)**: Running on Node < 22 fails to resolve `node:sqlite`. Upgrade to Node.js 22+ before starting the server or running tests.
- **Port `3000` conflicts (`EADDRINUSE`)**: Free port `3000` or override with `PORT=3001` (and `TEST_BASE_URL=http://127.0.0.1:3001` for `npm run test:contract`).
- **Resetting `./data/krikbuzz.sqlite`**: Stop the server, remove `./data/krikbuzz.sqlite` (plus any `-wal`/`-shm` sidecars), and restart so migrations and demo match seeding rebuild a clean file.
