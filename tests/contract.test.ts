import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { WebSocket } from 'ws';

const BASE_URL = process.env.TEST_BASE_URL || 'http://127.0.0.1:3000';
const WS_BASE = BASE_URL.replace(/^http/, 'ws');

async function jsonReq(path: string, init: RequestInit = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

describe('Krikbuzz Live HTTP & WebSocket contract', () => {
  it('GET /api/health returns ok', async () => {
    const { status, data } = await jsonReq('/api/health');
    assert.equal(status, 200);
    assert.equal(data.status, 'ok');
  });

  it('enforces auth signup/login and server-side fan vs admin role on /simulate', async () => {
    const email = `fan_${Date.now()}@example.com`;
    const signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'password123', name: 'Test Fan', role: 'admin' }),
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.role, 'fan'); // client role escalation blocked

    const login = await jsonReq('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'password123' }),
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token);

    // Unauthenticated simulate -> 401
    const unauth = await jsonReq('/api/matches/demo/simulate', { method: 'POST' });
    assert.equal(unauth.status, 401);

    // Fan simulate -> 403
    const asFan = await jsonReq('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${login.data.token}` },
    });
    assert.equal(asFan.status, 403);

    // Invalid/unknown Bearer token simulate -> 401
    const badToken = await jsonReq('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: 'Bearer invalid-token-value' },
    });
    assert.equal(badToken.status, 401);
  });

  it('always assigns role "fan" on POST /api/auth/signup regardless of client-supplied role fields', async () => {
    const stamp = Date.now();
    const attempts = [
      { email: `role_omit_${stamp}@example.com`, name: 'Default Role', extra: {} },
      { email: `role_admin_${stamp}@example.com`, name: 'Upper Admin', extra: { role: 'ADMIN' } },
      { email: `role_flag_${stamp}@example.com`, name: 'Flagged Admin', extra: { role: 'operator', isAdmin: true } },
    ];

    for (const attempt of attempts) {
      const signup = await jsonReq('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify({
          email: attempt.email,
          password: 'password123',
          name: attempt.name,
          ...attempt.extra,
        }),
      });
      assert.equal(signup.status, 201);
      assert.equal(signup.data.user.role, 'fan');
      assert.ok(signup.data.token);

      const login = await jsonReq('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: attempt.email, password: 'password123' }),
      });
      assert.equal(login.status, 200);
      assert.equal(login.data.user.role, 'fan');

      const simRes = await jsonReq('/api/matches/demo/simulate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${signup.data.token}` },
      });
      assert.equal(simRes.status, 403);
    }
  });

  it('returns matches and strictly ordered replay balls after since=<seq>', async () => {
    const mRes = await jsonReq('/api/matches');
    assert.equal(mRes.status, 200);
    assert.ok(mRes.data.matches.some((m: { id: string }) => m.id === 'demo'));

    const allRes = await jsonReq('/api/matches/demo/balls?since=0');
    assert.equal(allRes.status, 200);
    assert.ok(Array.isArray(allRes.data.balls));
    assert.ok(allRes.data.balls.length >= 1);

    const cut = allRes.data.balls[Math.max(0, allRes.data.balls.length - 5)].seq;
    const replay = await jsonReq(`/api/matches/demo/balls?since=${cut}`);
    assert.equal(replay.status, 200);
    for (let i = 0; i < replay.data.balls.length; i++) {
      assert.ok(replay.data.balls[i].seq > cut);
      if (i > 0) assert.ok(replay.data.balls[i].seq > replay.data.balls[i - 1].seq);
    }
  });

  it('enforces prediction locking and blocks double predictions', async () => {
    const email = `pred_${Date.now()}@example.com`;
    const signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'password123', name: 'Predictor' }),
    });
    const token = signup.data.token;

    // Over 1 is already locked on demo match
    const locked = await jsonReq('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(locked.status, 409);

    // Fetch next open over
    const meta = await jsonReq('/api/matches/demo/predictions', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (meta.data.nextOpenOver?.available) {
      const { innings, over } = meta.data.nextOpenOver;
      const first = await jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ innings, over, bucket: '6-10' }),
      });
      assert.equal(first.status, 201);

      const dup = await jsonReq('/api/matches/demo/predictions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: JSON.stringify({ innings, over, bucket: '11+' }),
      });
      assert.equal(dup.status, 409);
    }

    const lb = await jsonReq('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.ok(Array.isArray(lb.data.leaderboard));
  });

  it('blocks abusive chat with HTTP 422 and enforces 5 msgs / 10s rate limit', async () => {
    const email = `chat_${Date.now()}@example.com`;
    const signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'password123', name: 'Chatter' }),
    });
    const headers = { Authorization: `Bearer ${signup.data.token}` };

    const abusive = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'you are a fucking idiot go die' }),
    });
    assert.equal(abusive.status, 422);

    let hit429 = false;
    for (let i = 0; i < 7; i++) {
      const res = await jsonReq('/api/matches/demo/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({ text: `Nice shot ${i + 1}!` }),
      });
      if (res.status === 429) {
        hit429 = true;
        break;
      }
    }
    assert.equal(hit429, true, 'Expected HTTP 429 after 5 messages inside 10s');
  });

  it('allows exactly 5 chat messages per 10 seconds per fan and returns 429 with Retry-After on the 6th', async () => {
    const stamp = Date.now();
    const fan1Signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: `rate_fan1_${stamp}@example.com`,
        password: 'password123',
        name: 'Rate Fan One',
      }),
    });
    assert.equal(fan1Signup.status, 201);
    const fan1Headers = { Authorization: `Bearer ${fan1Signup.data.token}` };

    for (let i = 1; i <= 5; i++) {
      const res = await jsonReq('/api/matches/demo/chat', {
        method: 'POST',
        headers: fan1Headers,
        body: JSON.stringify({ text: `Clean cheer #${i}` }),
      });
      assert.equal(res.status, 201, `Expected message #${i} of 5 to succeed`);
    }

    const sixth = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      headers: fan1Headers,
      body: JSON.stringify({ text: 'Clean cheer #6 should be throttled' }),
    });
    assert.equal(sixth.status, 429);
    const retryHeader = Number.parseInt(sixth.headers.get('retry-after') || '', 10);
    assert.ok(Number.isFinite(retryHeader) && retryHeader >= 1, 'Expected positive Retry-After header');
    assert.ok(typeof sixth.data.retryAfterSec === 'number' && sixth.data.retryAfterSec >= 1);

    // Rate limit is isolated per fan account
    const fan2Signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: `rate_fan2_${stamp}@example.com`,
        password: 'password123',
        name: 'Rate Fan Two',
      }),
    });
    assert.equal(fan2Signup.status, 201);
    const otherFanMsg = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fan2Signup.data.token}` },
      body: JSON.stringify({ text: 'Different fan cheer should pass!' }),
    });
    assert.equal(otherFanMsg.status, 201);
  });

  it('fans out live balls to 50 concurrent WebSocket clients within 1s and replays missed seqs in order', async () => {
    const before = await jsonReq('/api/matches/demo/balls?since=0');
    const latestSeq = before.data.balls[before.data.balls.length - 1]?.seq ?? 0;
    const replayFrom = Math.max(0, latestSeq - 3);

    const clients: WebSocket[] = [];
    const receivedSeqs: number[][] = Array.from({ length: 50 }, () => []);
    const liveArrivalTimes = new Map<number, number>();
    let targetLiveSeq: number | null = null;

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        clients.forEach((c) => c.close());
        reject(new Error(`Timed out waiting for 50-client fan-out (received ${liveArrivalTimes.size}/50)`));
      }, 9000);

      for (let i = 0; i < 50; i++) {
        const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=${replayFrom}`);
        clients.push(ws);
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as { type: string; seq?: number };
          if (msg.type === 'ball' && typeof msg.seq === 'number') {
            receivedSeqs[i].push(msg.seq);
            if (msg.seq > latestSeq) {
              if (targetLiveSeq === null) targetLiveSeq = msg.seq;
              if (msg.seq === targetLiveSeq && !liveArrivalTimes.has(i)) {
                liveArrivalTimes.set(i, Date.now());
              }
              if (liveArrivalTimes.size === 50) {
                clearTimeout(timeout);
                resolve();
              }
            }
          }
        });
      }
    });

    clients.forEach((c) => c.close());

    // Assert every client got strictly increasing seq replay including missed balls
    for (let i = 0; i < 50; i++) {
      const seqs = receivedSeqs[i];
      assert.ok(seqs.length >= 1, `Client ${i} received no balls`);
      for (let j = 1; j < seqs.length; j++) {
        assert.ok(seqs[j] > seqs[j - 1], `Client ${i} received out-of-order seqs`);
      }
    }

    const times = Array.from(liveArrivalTimes.values());
    const spreadMs = Math.max(...times) - Math.min(...times);
    assert.ok(spreadMs < 1000, `50-client fan-out spread was ${spreadMs}ms (expected < 1000ms)`);
  });

  it('returns winProbability, poll, and provider status on match detail and /api/provider/status', async () => {
    const detail = await jsonReq('/api/matches/demo');
    assert.equal(detail.status, 200);
    assert.ok(detail.data.winProbability);
    assert.equal(detail.data.winProbability.teamA + detail.data.winProbability.teamB, 100);
    assert.ok(detail.data.poll);
    assert.equal(typeof detail.data.poll.total, 'number');
    assert.ok(detail.data.provider === 'demo_simulator' || detail.data.provider === 'external_api');

    const prov = await jsonReq('/api/provider/status');
    assert.equal(prov.status, 200);
    assert.ok(prov.data.mode === 'demo_simulator' || prov.data.mode === 'external_api');
  });

  it('broadcasts poll:vote updates over WebSocket and persists tallies', async () => {
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=0`);
    let initialTotal = 0;
    let updatedTotal = 0;

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close();
        reject(new Error('Timed out waiting for poll:vote WS event'));
      }, 5000);

      let voted = false;
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as { type: string; poll?: { total: number } };
        if (msg.type === 'poll:vote' && msg.poll) {
          if (!voted) {
            initialTotal = msg.poll.total;
            voted = true;
            ws.send(JSON.stringify({ type: 'poll:vote', option: 'teamA' }));
          } else if (msg.poll.total > initialTotal) {
            updatedTotal = msg.poll.total;
            clearTimeout(timeout);
            resolve();
          }
        }
      });
    });

    ws.close();
    assert.ok(updatedTotal === initialTotal + 1);

    const persisted = await jsonReq('/api/matches/demo/poll');
    assert.equal(persisted.status, 200);
    assert.ok(persisted.data.poll.total >= updatedTotal);
  });

  it('validates and broadcasts chat:message over WebSocket and caps retained history at 50', async () => {
    const ws = new WebSocket(`${WS_BASE}/ws?matchId=demo&since=0`);
    const tag = `WS_CHEER_${Date.now()}`;
    let sawEmptyError = false;
    let sawProfanityError = false;
    let sawBroadcast = false;

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.close();
        reject(new Error('Timed out waiting for chat:message WS checks'));
      }, 5000);

      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'chat:message', text: '   ' }));
        ws.send(JSON.stringify({ type: 'chat:message', text: 'you are a fucking idiot' }));
        ws.send(JSON.stringify({ type: 'chat:message', text: `Go team! ${tag}`, userName: 'Contract Fan' }));
      });

      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as {
          type: string;
          error?: string;
          message?: { text: string };
        };
        if (msg.type === 'chat:error' && msg.error?.includes('1–400')) {
          sawEmptyError = true;
        } else if (msg.type === 'chat:error' && msg.error?.toLowerCase().includes('profanity')) {
          sawProfanityError = true;
        } else if (msg.type === 'chat:message' && msg.message?.text.includes(tag)) {
          sawBroadcast = true;
        }

        if (sawEmptyError && sawProfanityError && sawBroadcast) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });

    ws.close();
    assert.equal(sawEmptyError, true);
    assert.equal(sawProfanityError, true);
    assert.equal(sawBroadcast, true);

    const history = await jsonReq('/api/matches/demo/chat');
    assert.equal(history.status, 200);
    assert.ok(Array.isArray(history.data.messages));
    assert.ok(history.data.messages.length <= 50);
  });

  it('returns cached CricAPI feed schemas from /api/cricket/matches and /api/cricket/upcoming', async () => {
    const feed = await jsonReq('/api/cricket/matches');
    assert.equal(feed.status, 200);
    assert.ok(feed.data.mode === 'demo_simulator' || feed.data.mode === 'external_api');
    assert.equal(typeof feed.data.configured, 'boolean');
    assert.equal(typeof feed.data.quotaExceeded, 'boolean');
    assert.ok(Array.isArray(feed.data.live));
    assert.ok(Array.isArray(feed.data.recent));
    assert.ok(Array.isArray(feed.data.upcoming));

    const upcoming = await jsonReq('/api/cricket/upcoming');
    assert.equal(upcoming.status, 200);
    assert.ok(Array.isArray(upcoming.data.upcoming));
  });

  it('protects POST /api/matches/sync with admin-only auth (401 unauth, 403 fan)', async () => {
    const unauth = await jsonReq('/api/matches/sync', { method: 'POST' });
    assert.equal(unauth.status, 401);

    const email = `syncfan_${Date.now()}@example.com`;
    const signup = await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password: 'password123', name: 'Sync Fan' }),
    });
    assert.equal(signup.status, 201);

    const asFan = await jsonReq('/api/matches/sync', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signup.data.token}` },
    });
    assert.equal(asFan.status, 403);
  });
});
