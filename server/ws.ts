import type { IncomingMessage } from 'node:http';
import type { Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import { createClient, type RedisClientType } from 'redis';
import {
  createChatMessage,
  getBallsSince,
  getFullMatchScorecard,
  getLatestSeq,
  getMatchById,
  getPollState,
  getUserBySessionHash,
  incrementPollVote,
} from './db.ts';
import { hashToken } from './auth.ts';
import { computeWinProbability } from './aiAnalyst.ts';
import type { Ball, PollOption, WsServerMessage } from '../src/shared/types.ts';

const INSTANCE_ID = process.env.INSTANCE_ID?.trim() || `inst_${Math.random().toString(36).slice(2, 10)}`;
const WS_PROFANITY_RE = /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|dickhead\w*|motherfucker\w*|cunt\w*|whore\w*|slut\w*|moron\w*|idiot\w*|chutiya\w*|madarchod\w*|behenchod\w*|gaandu\w*)\b/i;
const VALID_POLL_OPTIONS = new Set<PollOption>(['teamA', 'teamB', 'tie']);

interface HubClient extends WebSocket {
  isAlive?: boolean;
  matchId?: string;
  chatTimestamps?: number[];
  lastVoteAt?: number;
}

class MatchWebSocketHub {
  private wss: WebSocketServer | null = null;
  private rooms = new Map<string, Set<HubClient>>();
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private redisPub: RedisClientType | null = null;
  private redisSub: RedisClientType | null = null;

  attach(server: Server): void {
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request: IncomingMessage, socket, head) => {
      try {
        const url = new URL(request.url || '/', 'http://localhost');
        if (url.pathname !== '/ws') {
          return; // Ignore other upgrades (do not destroy Vite or unrelated sockets)
        }
        this.wss!.handleUpgrade(request, socket, head, (ws) => {
          this.wss!.emit('connection', ws, request);
        });
      } catch {
        socket.destroy();
      }
    });

    this.wss.on('connection', (rawWs: WebSocket, request: IncomingMessage) => {
      const ws = rawWs as HubClient;
      ws.isAlive = true;

      const url = new URL(request.url || '/ws', 'http://localhost');
      const matchId = url.searchParams.get('matchId')?.trim() || 'demo';
      const sinceParam = url.searchParams.get('since');
      const sinceSeq = sinceParam !== null && sinceParam !== '' ? Number.parseInt(sinceParam, 10) : null;

      const match = getMatchById(matchId);
      if (!match) {
        ws.close(1008, 'Match not found');
        return;
      }

      ws.matchId = matchId;

      ws.on('pong', () => {
        ws.isAlive = true;
      });

      ws.chatTimestamps = [];
      ws.lastVoteAt = 0;

      ws.on('message', (data) => {
        try {
          const parsed = JSON.parse(data.toString()) as {
            type?: string;
            text?: unknown;
            userName?: unknown;
            token?: unknown;
            option?: unknown;
          };

          if (parsed.type === 'ping') {
            ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
            return;
          }

          if (parsed.type === 'chat:message') {
            const rawText = typeof parsed.text === 'string' ? parsed.text.trim() : '';
            if (!rawText || rawText.length > 400) {
              this.sendRaw(ws, JSON.stringify({ type: 'chat:error', error: 'Message must be 1–400 characters.' }));
              return;
            }
            const now = Date.now();
            const windowHits = (ws.chatTimestamps || []).filter((ts) => now - ts < 10_000);
            if (windowHits.length >= 5) {
              this.sendRaw(ws, JSON.stringify({ type: 'chat:error', error: 'Rate limit exceeded (5 messages per 10 seconds).' }));
              return;
            }
            if (WS_PROFANITY_RE.test(rawText)) {
              this.sendRaw(ws, JSON.stringify({ type: 'chat:error', error: 'Message blocked by profanity filter.' }));
              return;
            }
            windowHits.push(now);
            ws.chatTimestamps = windowHits;

            // Optional authenticated session token from client; falls back cleanly to Stadium Fan
            let userId = 'usr_guest_fan';
            let userName =
              typeof parsed.userName === 'string' && parsed.userName.trim().length >= 2
                ? parsed.userName.trim().slice(0, 32)
                : 'Stadium Fan';
            let userRole: 'fan' | 'admin' = 'fan';

            if (typeof parsed.token === 'string' && parsed.token.trim().length > 0) {
              const authed = getUserBySessionHash(hashToken(parsed.token.trim()));
              if (authed) {
                userId = authed.id;
                userName = authed.name;
                userRole = authed.role;
              }
            }

            const message = createChatMessage({
              matchId,
              userId,
              userName,
              userRole,
              text: rawText,
            });
            this.broadcast(matchId, {
              type: 'chat:message',
              matchId,
              message,
            });
            return;
          }

          if (parsed.type === 'poll:vote') {
            const option = parsed.option as PollOption;
            if (!VALID_POLL_OPTIONS.has(option)) {
              this.sendRaw(ws, JSON.stringify({ type: 'poll:error', error: 'Invalid poll option.' }));
              return;
            }
            const now = Date.now();
            if (now - (ws.lastVoteAt || 0) < 750) {
              return;
            }
            ws.lastVoteAt = now;
            const poll = incrementPollVote(matchId, option);
            this.broadcast(matchId, {
              type: 'poll:vote',
              matchId,
              poll,
            });
          }
        } catch {
          // ignore malformed client messages
        }
      });

      ws.on('close', () => {
        this.removeClient(matchId, ws);
      });

      ws.on('error', () => {
        this.removeClient(matchId, ws);
      });

      // Deterministic Replay-before-Live: synchronously read and send all missed balls
      // BEFORE registering socket into the live broadcast room Set.
      const replayBalls =
        sinceSeq !== null && Number.isFinite(sinceSeq) && sinceSeq >= 0
          ? getBallsSince(matchId, sinceSeq)
          : [];

      const latestSeq = getLatestSeq(matchId);
      const room = this.ensureRoom(matchId);

      // Register client count preview (+1 for this connecting client)
      this.sendRaw(
        ws,
        JSON.stringify({
          type: 'connected',
          matchId,
          latestSeq,
          replayCount: replayBalls.length,
          viewers: room.size + 1,
        } satisfies WsServerMessage)
      );

      for (const ball of replayBalls) {
        this.sendRaw(ws, JSON.stringify(this.formatBallMessage(ball)));
      }

      const full = getFullMatchScorecard(matchId);
      if (full) {
        this.sendRaw(
          ws,
          JSON.stringify({
            type: 'scorecard',
            matchId,
            scorecard: full.scorecard,
          } satisfies WsServerMessage)
        );
        this.sendRaw(
          ws,
          JSON.stringify({
            type: 'win_probability',
            matchId,
            winProbability: computeWinProbability(full.match, full.scorecard),
          } satisfies WsServerMessage)
        );
      }

      const poll = getPollState(matchId);
      this.sendRaw(
        ws,
        JSON.stringify({
          type: 'poll:vote',
          matchId,
          poll,
        } satisfies WsServerMessage)
      );

      room.add(ws);
      this.broadcastLocal(matchId, {
        type: 'viewers',
        matchId,
        count: room.size,
      });
    });

    this.heartbeatTimer = setInterval(() => {
      for (const [matchId, clients] of this.rooms.entries()) {
        for (const client of clients) {
          if (client.isAlive === false) {
            client.terminate();
            this.removeClient(matchId, client);
            continue;
          }
          client.isAlive = false;
          try {
            client.ping();
          } catch {
            this.removeClient(matchId, client);
          }
        }
      }
    }, 25000);
    this.heartbeatTimer.unref?.();

    this.initOptionalRedisAdapter();
  }

  private async initOptionalRedisAdapter(): Promise<void> {
    const redisUrl = process.env.REDIS_URL?.trim();
    if (!redisUrl) return;
    try {
      const pubClient = createClient({ url: redisUrl });
      const subClient = pubClient.duplicate();
      pubClient.on('error', (err) => {
        console.error(`[${INSTANCE_ID}] Redis pub error:`, err.message);
      });
      subClient.on('error', (err) => {
        console.error(`[${INSTANCE_ID}] Redis sub error:`, err.message);
      });
      await Promise.all([pubClient.connect(), subClient.connect()]);
      await subClient.subscribe('krikbuzz:events', (raw: string) => {
        try {
          const env = JSON.parse(raw) as { origin: string; matchId: string; payload: WsServerMessage };
          if (env.origin === INSTANCE_ID) return;
          this.broadcastLocal(env.matchId, env.payload);
        } catch {
          // ignore invalid pubsub frame
        }
      });
      this.redisPub = pubClient as unknown as RedisClientType;
      this.redisSub = subClient as unknown as RedisClientType;
      console.log(`[${INSTANCE_ID}] Redis pub/sub connected (${redisUrl})`);
    } catch (err) {
      console.warn(
        `[${INSTANCE_ID}] Redis unavailable, continuing in single-instance mode:`,
        err instanceof Error ? err.message : err
      );
    }
  }

  formatBallMessage(ball: Ball): WsServerMessage {
    const { id: _id, seq, matchId, ...rest } = ball;
    return {
      type: 'ball',
      seq,
      matchId,
      ...rest,
      ball,
    };
  }

  broadcast(matchId: string, payload: WsServerMessage): void {
    this.broadcastLocal(matchId, payload);
    if (this.redisPub) {
      this.redisPub
        .publish(
          'krikbuzz:events',
          JSON.stringify({ origin: INSTANCE_ID, matchId, payload })
        )
        .catch(() => {});
    }
  }

  private broadcastLocal(matchId: string, payload: WsServerMessage): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;
    const frame = JSON.stringify(payload);
    for (const client of room) {
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.send(frame);
        } catch {
          this.removeClient(matchId, client);
        }
      }
    }
  }

  getViewerCount(matchId: string): number {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  getTotalViewerCount(): number {
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  private ensureRoom(matchId: string): Set<HubClient> {
    let room = this.rooms.get(matchId);
    if (!room) {
      room = new Set<HubClient>();
      this.rooms.set(matchId, room);
    }
    return room;
  }

  private removeClient(matchId: string, client: HubClient): void {
    const room = this.rooms.get(matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(matchId);
    } else {
      this.broadcastLocal(matchId, {
        type: 'viewers',
        matchId,
        count: room.size,
      });
    }
  }

  private sendRaw(ws: WebSocket, frame: string): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(frame);
      } catch {
        // socket closed during send
      }
    }
  }

  close(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.redisSub) {
      void this.redisSub.quit().catch(() => {});
      this.redisSub = null;
    }
    if (this.redisPub) {
      void this.redisPub.quit().catch(() => {});
      this.redisPub = null;
    }
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
  }
}

export const wsHub = new MatchWebSocketHub();
