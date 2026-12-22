import { useCallback, useEffect, useRef, useState } from 'react';
import { getAuthToken } from '../lib/api.ts';
import type {
  Ball,
  ChatMessage,
  ExternalMatch,
  InningsSummary,
  LeaderboardEntry,
  MatchPollState,
  PollOption,
  PredictionBucket,
  Scorecard,
  WinProbability,
  WsServerMessage,
} from '../shared/types.ts';

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'offline';

interface UseMatchSocketOptions {
  matchId: string;
  initialSeq: number;
  enabled?: boolean;
  onBall: (ball: Ball, isReplay: boolean) => void;
  onScorecard: (scorecard: Scorecard) => void;
  onCommentary: (seq: number, commentary: string, source: 'gemini' | 'fallback') => void;
  onWinProbability: (winProbability: WinProbability) => void;
  onPoll: (poll: MatchPollState) => void;
  onChat: (message: ChatMessage) => void;
  onChatError?: (error: string) => void;
  onPollError?: (error: string) => void;
  onLeaderboard: (leaderboard: LeaderboardEntry[]) => void;
  onPredictionScored: (innings: number, over: number, actualRuns: number, actualBucket: PredictionBucket) => void;
  onInningsSummary: (summary: InningsSummary) => void;
  onCycleReset: (cycle: number, scorecard: Scorecard) => void;
  onExternalScores?: (
    matches: Array<{ name: string; status: string; score: string }>,
    fetchedAt: string,
    payload?: {
      liveMatches?: ExternalMatch[];
      recentMatches?: ExternalMatch[];
      upcomingMatches?: ExternalMatch[];
    }
  ) => void;
  onMatchUpdate?: (payload: {
    matchId: string;
    status: string;
    score: Array<{ r: number; w: number; o: number; inning: string }>;
  }) => void;
}

export function useMatchSocket(opts: UseMatchSocketOptions) {
  const [status, setStatus] = useState<ConnectionState>('connecting');
  const [viewers, setViewers] = useState(0);
  const lastSeqRef = useRef<number>(opts.initialSeq);
  const wsRef = useRef<WebSocket | null>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    lastSeqRef.current = opts.initialSeq;
  }, [opts.matchId, opts.initialSeq]);

  const sendWsChat = useCallback((text: string, userName?: string): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    const token = getAuthToken();
    ws.send(
      JSON.stringify({
        type: 'chat:message',
        text,
        ...(userName ? { userName } : {}),
        ...(token ? { token } : {}),
      })
    );
    return true;
  }, []);

  const sendPollVote = useCallback((option: PollOption): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify({ type: 'poll:vote', option }));
    return true;
  }, []);

  const isEnabled = opts.enabled !== false;

  useEffect(() => {
    if (!opts.matchId || !isEnabled) return;

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let disposed = false;
    let attempt = 0;
    let replayRemaining = 0;

    const connect = () => {
      if (disposed) return;
      if (!navigator.onLine) {
        setStatus('offline');
        reconnectTimer = setTimeout(connect, 2500);
        return;
      }

      setStatus(attempt === 0 ? 'connecting' : 'reconnecting');
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = Math.max(0, lastSeqRef.current);
      const url = `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(opts.matchId)}&since=${since}`;

      try {
        ws = new WebSocket(url);
        wsRef.current = ws;
      } catch {
        scheduleReconnect();
        return;
      }

      ws.onopen = () => {
        if (disposed) return;
        attempt = 0;
        setStatus('live');
      };

      ws.onmessage = (event) => {
        if (disposed) return;
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(event.data) as WsServerMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'connected':
            replayRemaining = msg.replayCount;
            setViewers(msg.viewers);
            break;
          case 'viewers':
            setViewers(msg.count);
            break;
          case 'ball': {
            const isReplay = replayRemaining > 0;
            if (isReplay) replayRemaining -= 1;
            const incomingBall: Ball = msg.ball ?? {
              id: `ws_${msg.matchId}_${msg.seq}`,
              matchId: msg.matchId,
              cycle: msg.cycle,
              seq: msg.seq,
              innings: msg.innings,
              over: msg.over,
              ballInOver: msg.ballInOver,
              legal: msg.legal,
              runs: msg.runs,
              batRuns: msg.batRuns,
              extraRuns: msg.extraRuns,
              extra: msg.extra,
              wicket: msg.wicket,
              wicketType: msg.wicketType,
              dismissedBatter: msg.dismissedBatter,
              batter: msg.batter,
              nonStriker: msg.nonStriker,
              bowler: msg.bowler,
              commentary: msg.commentary,
              commentarySource: msg.commentarySource,
              createdAt: msg.createdAt,
            };
            if (incomingBall.seq > lastSeqRef.current) {
              lastSeqRef.current = incomingBall.seq;
            }
            optsRef.current.onBall(incomingBall, isReplay);
            break;
          }
          case 'scorecard':
            optsRef.current.onScorecard(msg.scorecard);
            break;
          case 'commentary':
            optsRef.current.onCommentary(msg.seq, msg.commentary, msg.commentarySource);
            break;
          case 'win_probability':
            optsRef.current.onWinProbability(msg.winProbability);
            break;
          case 'poll:vote':
            optsRef.current.onPoll(msg.poll);
            break;
          case 'chat':
          case 'chat:message':
            optsRef.current.onChat(msg.message);
            break;
          case 'chat:error':
            optsRef.current.onChatError?.(msg.error);
            break;
          case 'poll:error':
            optsRef.current.onPollError?.(msg.error);
            break;
          case 'leaderboard':
            optsRef.current.onLeaderboard(msg.leaderboard);
            break;
          case 'prediction_scored':
            optsRef.current.onPredictionScored(
              msg.innings,
              msg.over,
              msg.actualRuns,
              msg.actualBucket
            );
            break;
          case 'innings_summary':
            optsRef.current.onInningsSummary(msg.summary);
            break;
          case 'cycle_reset':
            optsRef.current.onCycleReset(msg.cycle, msg.scorecard);
            break;
          case 'external_score_update':
            optsRef.current.onExternalScores?.(msg.matches, msg.fetchedAt, {
              liveMatches: msg.liveMatches,
              recentMatches: msg.recentMatches,
              upcomingMatches: msg.upcomingMatches,
            });
            break;
          case 'match:update':
            optsRef.current.onMatchUpdate?.({
              matchId: msg.matchId,
              status: msg.status,
              score: msg.score,
            });
            break;
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        wsRef.current = null;
        scheduleReconnect();
      };

      ws.onerror = () => {
        ws?.close();
      };
    };

    const scheduleReconnect = () => {
      if (disposed) return;
      attempt += 1;
      setStatus(navigator.onLine ? 'reconnecting' : 'offline');
      const delay = Math.min(8000, 600 * Math.pow(1.6, attempt));
      reconnectTimer = setTimeout(connect, delay);
    };

    const handleOnline = () => {
      if (!disposed) {
        attempt = 0;
        if (reconnectTimer) clearTimeout(reconnectTimer);
        connect();
      }
    };
    const handleOffline = () => {
      if (!disposed) setStatus('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    connect();

    return () => {
      disposed = true;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) {
        ws.onclose = null;
        ws.close();
      }
      wsRef.current = null;
    };
  }, [opts.matchId, isEnabled]);

  return { status, viewers, sendWsChat, sendPollVote };
}
