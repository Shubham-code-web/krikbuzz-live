# Krikbuzz Live

Real-time mobile-first cricket match centre with sub-second WebSocket delivery fan-out, deterministic reconnect replay, AI commentary and win probability, over predictions, moderated fan chat, grounded match Q&A, and optional live CricketData.org fixtures.

**Live Demo:** [https://krikbuzz-live-2.ai.studio](https://krikbuzz-live-2.ai.studio)

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the system diagram, data model, and design trade-offs.

---

## Setup

### Prerequisites
- Node.js 22+ (uses built-in `node:sqlite`)
- Optional: Docker & Docker Compose for multi-instance Redis pub/sub mode

### Local Development
```bash
npm install
cp .env.example .env   # optional; runs out of the box with no secrets set
npm run dev            # Express + WebSocket + Vite dev server on http://localhost:3000
```

### Production Build
```bash
npm run build          # Builds client (dist/) and server bundle (dist/server.mjs)
npm start              # Runs production server on PORT (default 3000)
```

### Multi-Instance Scaling (Optional Redis Pub/Sub)
```bash
docker compose up --build
```
Runs `redis:7-alpine`, primary `app-1` (`:3001`, `DEMO_SIMULATOR=true`), and replica `app-2` (`:3002`, `DEMO_SIMULATOR=false`).

---

## Environment Variables (`.env.example`)

All environment variables are optional—leaving them blank runs the full app in single-server demo mode with deterministic rule-based fallbacks. Never commit `.env` or real API keys (`.gitignore` excludes `.env*` and `data/`).

| Variable | Default / Blank Behavior | Purpose |
| --- | --- | --- |
| `GEMINI_API_KEY` | Rule-based fallback | Server-side Gemini AI commentary, win probability, moderation, innings summaries, and grounded Q&A |
| `CRICKET_API_KEY` | Demo simulator only | Optional CricketData.org (CricAPI) key; server-side only, quota-protected (20m live, 6h upcoming, 15m restart guard) |
| `CRICKET_API_URL` | `https://api.cricapi.com/v1/currentMatches` | Optional override for CricAPI base endpoint |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | One-time UI **Claim Admin** tab | Pre-seeds the admin account on startup when configured |
| `REDIS_URL` | Single-instance mode | Optional Redis URL for multi-instance WebSocket pub/sub |
| `INSTANCE_ID` | `single` / random ID | Instance label reported by `/api/health` |
| `DEMO_SIMULATOR` | `true` | Drives always-live `demo` match and CricAPI sync on the primary instance only |
| `DEMO_BALL_INTERVAL_MS` | `2800` | Cadence (clamped `1000–3000ms`) for the live demo ball simulator |
| `SQLITE_PATH` | `./data/krikbuzz.sqlite` | Path to the SQLite database file (mount a persistent disk at `/data` with `SQLITE_PATH=/data/krikbuzz.sqlite` on Render/Railway/Docker so fixtures persist across redeploys) |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` | Ephemeral / disabled | Optional persistent VAPID keys for background Web Push wicket notifications |

---

## Test Logins & Admin Setup

No hardcoded credentials are committed to the repository.

- **Fan account (any visitor):** Open **Sign In → Sign Up** in the app header, or call `POST /api/auth/signup` with `{ email, password, name }`. Public signup **always** assigns `role: "fan"`.
- **Admin account (operator):**
  - If `ADMIN_EMAIL` and `ADMIN_PASSWORD` are configured in environment secrets, sign in with those credentials.
  - Otherwise, when no admin exists yet, open **Sign In → Claim Admin** in the UI (or call `POST /api/auth/claim-admin` with an 8+ character password). Once claimed, that endpoint permanently returns `403`.
- **Incognito / read-only viewing:** Live scoreboard, ball-by-ball commentary, scorecard, graphs, leaderboard, live poll, guest fan chat, and **Ask the match** work immediately in an incognito window without signing in.

---

## Feature Status

| Area | Status | Notes |
| --- | --- | --- |
| Auth & server-enforced roles | Live | Salted `scrypt` password hashing, SHA-256 hashed DB sessions, `fan` vs `admin` |
| Sequenced balls, replay & scorecard | Live | Strict monotonic `seq` per match, `GET .../balls?since=<seq>`, computed innings/extras/FOW |
| Realtime WebSocket hub (`/ws`) | Live | 50-client fan-out tested (< 1s), deterministic replay-before-live, optional Redis pub/sub |
| Always-live demo simulator | Live | Drives match `demo` every ~2.8s, loops across cycles while preserving monotonic `seq` |
| Over predictions & leaderboard | Live | One pick (`0-5`, `6-10`, `11+`) per fan per over, locked on first ball, auto-scored (`10`/`3`/`0` pts) |
| Fan chat, poll & moderation | Live | Live `poll:vote` + `chat:message`, 5 msgs / 10s rate limit, profanity + AI moderation (`422`) |
| AI commentary & win probability | Live (with fallback) | Non-blocking Gemini upgrade over instant rule-based/formula baseline |
| Ask the Match (grounded Q&A) | Live (with fallback) | Strictly grounded in computed scorecard and ball history (`asOfSeq`), 4 one-tap starter question chips (including an unanswerable refusal demo), and voice input via Web Speech API |
| Innings summaries | Live (with fallback) | 3 factual highlights generated when each innings concludes |
| CricketData.org live & upcoming sync | Live (quota-safe) | 20m live poll, 6h upcoming cache, 15m restart guard, `Sri Lanka` & `India` `series_info` lookup, server-side `CRICKET_API_URL` resolution |
| Cricbuzz-style UI & graphs | Live | Featured ticker, win probability bar, Recent Balls strip, expandable Scorecard, Manhattan & RR charts, live `match:update` patching |
| Accessibility (ARIA) | Live | Skip-to-content link, descriptive `aria-label`s on icon-only/compact controls, voice input & Recent Balls/Over Breakdown items (`role="list"`/`listitem`), `aria-expanded`+`aria-controls` Scorecard accordion, `aria-pressed` prediction buckets (`0-5`/`6-10`/`11+`), atomic `aria-live="polite"` score/event/commentary regions, `aria-current` navigation |
| PWA & VAPID Web Push | Live | `manifest.json`, offline service worker (`/sw.js`), background wicket push notifications |

---

## Required API & WebSocket Contract

Exact paths and payloads are preserved and covered by automated contract tests (`npm run test:contract`):

| Endpoint | Notes |
| --- | --- |
| `GET /api/health` | `{ "status": "ok", "instanceId", "provider" }` |
| `POST /api/auth/signup` | `{ email, password, name }` → `{ token, user }` (role always `fan`) |
| `POST /api/auth/login` | `{ email, password }` → `{ token, user }` |
| `GET /api/matches` | Lists matches including always-live `demo` |
| `GET /api/matches/:id/balls?since=<seq>` | Returns `{ balls }` with every ball where `seq > since` |
| `WS /ws?matchId=<id>&since=<seq>` | Emits `{ type: "ball", seq, ... }` plus `scorecard`, `win_probability`, `poll:vote`, `chat:message`, `external_score_update` |
| `POST /api/matches/:id/predictions` | `{ innings, over, bucket }` (`0-5` \| `6-10` \| `11+`), auth required |
| `GET /api/matches/:id/leaderboard` | Ranked leaderboard with exact/adjacent hit counts |
| `POST /api/matches/:id/chat` | `{ text }` (auth required, 5 / 10s rate limit, AI moderation HTTP `422`) |
| `POST /api/matches/:id/ask` | `{ question }` → `{ answer, grounded, matchId, asOfSeq }` |
| `POST /api/matches/:id/simulate` | Admin-only (`401`/`403` for unauth/`fan`) |

Additional endpoints: `GET /api/provider/status`, `GET /api/cricket/matches`, `GET /api/cricket/upcoming`, `POST /api/matches/sync` (admin-only), `GET /api/matches/:id/poll`, `POST /api/matches/:id/poll/vote`, `GET /api/push/public-key`, `POST /api/push/subscribe`, `POST /api/push/unsubscribe`.

---

## Verification & Tests

```bash
npm run lint           # TypeScript type check (tsc --noEmit)
npm run build          # Client + server production bundle
npm test               # 18 unit tests: cricket engine, duplicate/post-first-ball prediction rejection, 0-5/6-10/11+ boundary scoring + idempotent DB persistence, deterministic innings summary fallbacks (no GEMINI_API_KEY), mocked CricAPI quota guard & URL normalization
npm run test:contract  # 13 HTTP & WS contract tests against :3000: signup always returns role "fan", simulate 401 (unauth/invalid token) & 403 (fan), exact 5 msgs/10s chat rate limit (429 + Retry-After + per-fan isolation), 50-client WS fan-out (< 1s) & replay ordering
```

---

## Troubleshooting

- **Node.js 22+ / `node:sqlite` error (`ERR_UNKNOWN_BUILTIN_MODULE`):** This project uses Node's built-in `node:sqlite` module. Check `node -v` and upgrade to Node.js 22 or newer before running `npm run dev` or `npm test`.
- **Port `3000` already in use (`EADDRINUSE`):** Another dev server or process is bound to port `3000`. Stop that process (e.g., `lsof -i :3000` and `kill <pid>`), or start on a different port with `PORT=3001 npm run dev` (set `TEST_BASE_URL=http://127.0.0.1:3001` when running `npm run test:contract`).
- **Resetting local SQLite state (`./data/krikbuzz.sqlite`):** To start from a clean database, stop the server, delete `./data/krikbuzz.sqlite` (and any leftover `-wal`/`-shm` files if present), and restart the server—schema creation and demo seeding run automatically on boot.

---

## AI Usage Log

### Runtime AI (Server-Side Only via `@google/genai`)
| Feature | Module | Models | Fallback & Guardrails |
| --- | --- | --- | --- |
| Ball commentary & live win probability | `server/aiAnalyst.ts`, `server/ai.ts` | `gemini-3.5-flash-lite` | Instant rule-based commentary & formula probability broadcast first; Gemini upgrades asynchronously with cooldown throttling |
| Fan chat moderation | `server/ai.ts` | `gemini-3.5-flash-lite` | Fast regex profanity filter + structured JSON AI moderation (`allowed`, `reason`); blocks abuse with HTTP `422` |
| Ask the Match (Q&A) | `server/ai.ts` | `gemini-3.5-flash-lite`, `gemini-helium` | Prompt strictly grounded in computed scorecard and recent balls; refuses unanswerable/speculative questions |
| Innings summary | `server/ai.ts` | `gemini-3.5-flash-lite` | Rule-based 3-point factual fallback when `GEMINI_API_KEY` is missing or rate-limited |

### Development AI Assistance
- AI coding assistance was used to scaffold/iterate on the Express + WebSocket hub, Cricbuzz-style React/Tailwind UI, CricAPI quota-safe sync service, SQLite corruption recovery, unit/contract test suites, and documentation (`README.md`, `ARCHITECTURE.md`).
- All external API keys (`GEMINI_API_KEY`, `CRICKET_API_KEY`, VAPID keys) remain strictly server-side environment secrets and are never exposed to the browser or committed to Git.
