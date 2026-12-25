import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertCircle,
  BarChart3,
  LineChart,
  LogOut,
  MessageSquare,
  Mic,
  RefreshCw,
  Target,
  Trophy,
} from 'lucide-react';
import { api, setAuthToken, type MatchListItem } from './lib/api.ts';
import { useMatchSocket } from './hooks/useMatchSocket.ts';
import {
  sendWicketBrowserNotification,
  subscribeToWicketPush,
  unsubscribeFromWicketPush,
  useOnlineStatus,
  usePWAInstall,
} from './hooks/usePWAInstall.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { FeaturedTicker } from './components/FeaturedTicker.tsx';
import { ScoreboardHero } from './components/ScoreboardHero.tsx';
import { BallFeed } from './components/BallFeed.tsx';
import { FullScorecardView } from './components/FullScorecardView.tsx';
import { OversGraphsView } from './components/OversGraphsView.tsx';
import { FanZonePanel } from './components/FanZonePanel.tsx';
import { PredictionsPanel } from './components/PredictionsPanel.tsx';
import { LeaderboardPanel } from './components/LeaderboardPanel.tsx';
import { AskMatchPanel } from './components/AskMatchPanel.tsx';
import { NewsStatsView, ScheduleView } from './components/ScheduleAndStatsViews.tsx';
import { RealScoresStrip } from './components/RealScoresStrip.tsx';
import { UpcomingMatchesView } from './components/UpcomingMatchesView.tsx';
import type {
  Ball,
  ChatMessage,
  CricketFeedResponse,
  ExtraType,
  InningsSummary,
  LeaderboardEntry,
  Match,
  MatchPollState,
  Prediction,
  PredictionBucket,
  PredictionDistribution,
  Scorecard,
  User,
  WinProbability,
} from './shared/types.ts';

type TopSection = 'live' | 'upcoming' | 'schedule' | 'stats';
type DetailTab = 'live' | 'scorecard' | 'graphs' | 'fanzone';
type SideTab = 'predict' | 'leaderboard' | 'ask';
type MobileNavTab = 'live' | 'scorecard' | 'predict' | 'ask' | 'fanzone';

interface EventBanner {
  id: number;
  label: 'FOUR!' | 'SIX!' | 'WICKET!';
  detail: string;
  tone: 'four' | 'six' | 'wicket';
}

const OFFLINE_CACHE_KEY = 'krikbuzz_offline_snapshot_v1';

function dedupeBallsBySeq(list: Ball[]): Ball[] {
  const seen = new Set<number>();
  const out: Ball[] = [];
  for (const b of list) {
    if (!seen.has(b.seq)) {
      seen.add(b.seq);
      out.push(b);
    }
  }
  out.sort((a, b) => b.seq - a.seq);
  return out;
}

export default function App() {
  const [matches, setMatches] = useState<MatchListItem[]>([]);
  const [activeMatchId, setActiveMatchId] = useState<string>('demo');
  const [match, setMatch] = useState<Match | null>(null);
  const [scorecard, setScorecard] = useState<Scorecard | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predictions, setPredictions] = useState<Prediction[]>([]);
  const [distribution, setDistribution] = useState<PredictionDistribution | null>(null);
  const [winProbability, setWinProbability] = useState<WinProbability | null>(null);
  const [poll, setPoll] = useState<MatchPollState | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [externalMatches, setExternalMatches] = useState<
    Array<{ name: string; status: string; score: string }>
  >([]);
  const [cricketFeed, setCricketFeed] = useState<CricketFeedResponse>({
    mode: 'demo_simulator',
    configured: false,
    quotaExceeded: false,
    lastCurrentSyncAt: null,
    lastUpcomingSyncAt: null,
    lastError: null,
    live: [],
    recent: [],
    upcoming: [],
  });

  const [topSection, setTopSection] = useState<TopSection>('live');
  const [detailTab, setDetailTab] = useState<DetailTab>('live');
  const [sideTab, setSideTab] = useState<SideTab>('predict');
  const [mobilePanel, setMobilePanel] = useState<MobileNavTab | 'graphs'>('live');
  const [selectedInnings, setSelectedInnings] = useState<number>(1);

  const [user, setUser] = useState<User | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authInitialTab, setAuthInitialTab] = useState<'login' | 'signup'>('login');
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  useEffect(() => {
    if (!showIOSGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowIOSGuide(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showIOSGuide]);

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'wicket' } | null>(null);
  const [eventBanner, setEventBanner] = useState<EventBanner | null>(null);
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const [syncingMatches, setSyncingMatches] = useState(false);

  const isOnline = useOnlineStatus();
  const { isInstallable, isIOS, install } = usePWAInstall();
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seenSeqRef = useRef<Set<number>>(new Set());

  const showToast = useCallback((text: string, tone: 'info' | 'wicket' = 'info') => {
    setToast({ text, tone });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToast(null), 3500);
  }, []);

  const triggerEventBanner = useCallback((banner: Omit<EventBanner, 'id'>) => {
    setEventBanner({ ...banner, id: Date.now() });
    if (bannerTimerRef.current) clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = setTimeout(() => setEventBanner(null), 3200);
  }, []);

  // Load match list & optional external live feed status
  useEffect(() => {
    api
      .getMatches()
      .then((res) => setMatches(res.matches))
      .catch(() => {});
    api
      .getProviderStatus()
      .then((res) => {
        if (Array.isArray(res.lastExternalMatches) && res.lastExternalMatches.length > 0) {
          setExternalMatches(res.lastExternalMatches);
        }
      })
      .catch(() => {});
    api
      .getCricketMatches()
      .then((res) => {
        setCricketFeed(res);
      })
      .catch(() => {});
  }, []);

  // Load active match detail (with offline snapshot fallback)
  const loadMatch = useCallback(async (matchId: string) => {
    setLoading(true);
    setLoadError(null);
    try {
      const detail = await api.getMatchDetail(matchId);
      setMatch(detail.match);
      setScorecard(detail.scorecard);
      setSelectedInnings(detail.scorecard.currentInnings);
      const uniqueRecent = dedupeBallsBySeq(detail.recentBalls);
      seenSeqRef.current = new Set(uniqueRecent.map((b) => b.seq));
      setBalls(uniqueRecent);
      setSummaries(detail.inningsSummaries);
      setChat(detail.chat);
      setLeaderboard(detail.leaderboard);
      setWinProbability(detail.winProbability ?? null);
      setPoll(detail.poll ?? null);
      setChatError(null);
      try {
        localStorage.setItem(
          `${OFFLINE_CACHE_KEY}_${matchId}`,
          JSON.stringify({
            match: detail.match,
            scorecard: detail.scorecard,
            winProbability: detail.winProbability ?? null,
            poll: detail.poll ?? null,
            recentBalls: uniqueRecent,
            inningsSummaries: detail.inningsSummaries,
          })
        );
      } catch {
        // ignore storage quota
      }
    } catch {
      try {
        const raw = localStorage.getItem(`${OFFLINE_CACHE_KEY}_${matchId}`);
        if (raw) {
          const cached = JSON.parse(raw) as {
            match: Match;
            scorecard: Scorecard;
            winProbability?: WinProbability | null;
            poll?: MatchPollState | null;
            recentBalls: Ball[];
            inningsSummaries: InningsSummary[];
          };
          setMatch(cached.match);
          setScorecard(cached.scorecard);
          setWinProbability(cached.winProbability ?? null);
          setPoll(cached.poll ?? null);
          setSelectedInnings(cached.scorecard.currentInnings);
          const uniqueCached = dedupeBallsBySeq(cached.recentBalls);
          seenSeqRef.current = new Set(uniqueCached.map((b) => b.seq));
          setBalls(uniqueCached);
          setSummaries(cached.inningsSummaries);
          setLoadError(null);
          return;
        }
      } catch {
        // ignore parse failure
      }
      setLoadError('Unable to load match data. Please check your connection and try again.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMatch(activeMatchId);
  }, [activeMatchId, loadMatch]);

  // Refresh user predictions & crowd distribution
  const refreshPredictions = useCallback(async (matchId: string) => {
    try {
      const res = await api.getPredictions(matchId);
      setDistribution(res.distribution);
      setPredictions(res.predictions);
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    void refreshPredictions(activeMatchId);
  }, [activeMatchId, user, refreshPredictions]);

  // Cache latest scorecard snapshots for offline PWA viewing
  useEffect(() => {
    if (!match || !scorecard) return;
    try {
      localStorage.setItem(
        `${OFFLINE_CACHE_KEY}_${match.id}`,
        JSON.stringify({
          match,
          scorecard,
          winProbability,
          poll,
          recentBalls: balls.slice(0, 30),
          inningsSummaries: summaries,
        })
      );
    } catch {
      // ignore quota
    }
  }, [match, scorecard, winProbability, poll, balls, summaries]);

  const initialSeq = useMemo(() => {
    if (!scorecard) return 0;
    return scorecard.latestSeq;
  }, [scorecard?.matchId]); // eslint-disable-line react-hooks/exhaustive-deps

  const { status: wsStatus, viewers, sendWsChat, sendPollVote } = useMatchSocket({
    matchId: activeMatchId,
    initialSeq,
    enabled: scorecard?.matchId === activeMatchId,
    onBall: (ball, isReplay) => {
      if (seenSeqRef.current.has(ball.seq)) return;
      seenSeqRef.current.add(ball.seq);
      setBalls((prev) => dedupeBallsBySeq([ball, ...prev]).slice(0, 60));

      if (!isReplay) {
        if (ball.wicket) {
          const detail = `${ball.dismissedBatter || ball.batter} out (${ball.wicketType || 'out'}) · ${ball.bowler}`;
          triggerEventBanner({ label: 'WICKET!', detail, tone: 'wicket' });
          if (alertsEnabled) {
            sendWicketBrowserNotification('Krikbuzz Live — Wicket!', detail);
          }
        } else if (ball.batRuns === 6) {
          triggerEventBanner({
            label: 'SIX!',
            detail: `${ball.batter} launches ${ball.bowler} over the ropes`,
            tone: 'six',
          });
        } else if (ball.batRuns === 4) {
          triggerEventBanner({
            label: 'FOUR!',
            detail: `${ball.batter} finds the boundary off ${ball.bowler}`,
            tone: 'four',
          });
        }
      }
    },
    onScorecard: (nextCard) => {
      setScorecard(nextCard);
      setMatches((prev) =>
        prev.map((m) => (m.id === nextCard.matchId ? { ...m, scorecard: nextCard } : m))
      );
      setSelectedInnings((prev) => {
        if (
          nextCard.currentInnings === 2 &&
          prev === 1 &&
          nextCard.innings.length === 2 &&
          nextCard.innings[1].legalBalls === 0
        ) {
          return 2;
        }
        return prev;
      });
    },
    onCommentary: (seq, commentary, commentarySource) => {
      setBalls((prev) =>
        prev.map((b) => (b.seq === seq ? { ...b, commentary, commentarySource } : b))
      );
    },
    onWinProbability: (wp) => {
      setWinProbability(wp);
    },
    onPoll: (nextPoll) => {
      setPoll(nextPoll);
    },
    onChat: (message) => {
      setChat((prev) => {
        if (prev.some((m) => m.id === message.id)) return prev;
        return [...prev.slice(-49), message];
      });
    },
    onChatError: (errMsg) => {
      setChatError(errMsg);
    },
    onLeaderboard: (nextBoard) => {
      setLeaderboard(nextBoard);
    },
    onPredictionScored: (innings, over, actualRuns, actualBucket) => {
      showToast(`Inn ${innings}, Over ${over}: ${actualRuns} runs (${actualBucket})`, 'info');
      void refreshPredictions(activeMatchId);
    },
    onInningsSummary: (summary) => {
      setSummaries((prev) => {
        const filtered = prev.filter(
          (s) => !(s.cycle === summary.cycle && s.innings === summary.innings)
        );
        return [...filtered, summary].sort((a, b) => a.innings - b.innings);
      });
    },
    onCycleReset: (_cycle, freshCard) => {
      seenSeqRef.current = new Set();
      setBalls([]);
      setSummaries([]);
      setScorecard(freshCard);
      setSelectedInnings(1);
      showToast('New live demo match started', 'info');
      void refreshPredictions(activeMatchId);
    },
    onExternalScores: (liveMatches, fetchedAt, payload) => {
      setExternalMatches(liveMatches);
      if (payload?.liveMatches || payload?.recentMatches || payload?.upcomingMatches) {
        setCricketFeed((prev) => {
          const nextLive = payload.liveMatches ?? prev.live;
          const nextRecent = payload.recentMatches ?? prev.recent;
          const nextUpcoming = payload.upcomingMatches ?? prev.upcoming;
          const hasRealMatches =
            nextLive.length > 0 || nextRecent.length > 0 || nextUpcoming.length > 0;
          return {
            ...prev,
            mode: hasRealMatches ? 'external_api' : 'demo_simulator',
            configured: hasRealMatches ? true : prev.configured,
            quotaExceeded: hasRealMatches ? false : prev.quotaExceeded,
            lastCurrentSyncAt: fetchedAt || prev.lastCurrentSyncAt,
            live: nextLive,
            recent: nextRecent,
            upcoming: nextUpcoming,
          };
        });
      }
    },
    onMatchUpdate: ({ matchId: extId, status: extStatus, score: extScore }) => {
      setCricketFeed((prev) => {
        const updateList = (list: typeof prev.live) =>
          list.map((m) =>
            m.id === extId ? { ...m, status: extStatus, score: extScore } : m
          );
        const nextLive = updateList(prev.live);
        const nextRecent = updateList(prev.recent);
        const nextUpcoming = updateList(prev.upcoming);
        return {
          ...prev,
          live: nextLive,
          recent: nextRecent,
          upcoming: nextUpcoming,
        };
      });
    },
  });

  const handleSelectMatch = (matchId: string) => {
    setActiveMatchId(matchId);
    setTopSection('live');
    setDetailTab('live');
    setMobilePanel('live');
  };

  const handleAuthenticated = (token: string, nextUser: User) => {
    setAuthToken(token);
    setUser(nextUser);
    showToast(`Signed in as ${nextUser.name}`, 'info');
  };

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setPredictions([]);
    showToast('Signed out', 'info');
  };

  const handleToggleAlerts = async () => {
    if (alertsEnabled) {
      try {
        const endpoint = await unsubscribeFromWicketPush();
        if (endpoint) {
          await api.unsubscribePush(endpoint);
        }
      } catch {
        // ignore unsubscribe errors
      }
      setAlertsEnabled(false);
      showToast('Wicket alerts muted', 'info');
      return;
    }
    if (typeof window === 'undefined' || !('Notification' in window)) {
      showToast('Notifications are not supported in this browser.', 'info');
      return;
    }
    const perm =
      Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (perm !== 'granted') {
      showToast('Enable notifications in browser settings for wicket alerts.', 'info');
      return;
    }

    setAlertsEnabled(true);
    try {
      const keyRes = await api.getPushPublicKey();
      if (keyRes.enabled && keyRes.publicKey) {
        const sub = await subscribeToWicketPush(keyRes.publicKey);
        if (sub) {
          await api.subscribePush(sub, activeMatchId);
          showToast('Background wicket push alerts enabled', 'info');
          return;
        }
      }
    } catch {
      // Fallback gracefully to live in-tab notifications
    }
    showToast('Wicket alerts enabled', 'info');
  };

  const handleInstallClick = async () => {
    if (isInstallable) {
      await install();
    } else if (isIOS) {
      setShowIOSGuide(true);
    }
  };

  const handleSubmitPrediction = async (
    innings: number,
    over: number,
    bucket: PredictionBucket
  ) => {
    const res = await api.submitPrediction(activeMatchId, innings, over, bucket);
    setPredictions((prev) => [res.prediction, ...prev]);
    setDistribution(res.distribution);
    showToast(`Locked ${bucket} runs for Over ${over}`, 'info');
  };

  const handleSimulateBall = async (override?: {
    runs?: number;
    extra?: ExtraType;
    wicket?: boolean;
  }) => {
    try {
      await api.simulateBall(activeMatchId, override);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Simulation failed.', 'info');
    }
  };

  const handleSyncNow = async () => {
    if (syncingMatches) return;
    setSyncingMatches(true);
    try {
      const res = await api.syncMatches();
      setCricketFeed(res.feed);
      if (!res.ok) {
        const msg =
          res.result.error ||
          (res.result.skippedReason === 'in_flight'
            ? 'A match sync is already in progress.'
            : 'Match sync did not complete.');
        showToast(msg, 'info');
        return;
      }
      if (res.result.skippedReason === 'no_api_key') {
        showToast('CRICKET_API_KEY is not configured on the server.', 'info');
        return;
      }
      showToast(
        `Synced ${res.feed.live.length} live & ${res.feed.upcoming.length} upcoming matches`,
        'info'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Match sync failed.', 'info');
    } finally {
      setSyncingMatches(false);
    }
  };

  const hasRealExternalMatches =
    cricketFeed.live.length > 0 || cricketFeed.recent.length > 0 || cricketFeed.upcoming.length > 0;
  const visibleLocalMatches = useMemo(
    () => (hasRealExternalMatches ? matches.filter((m) => m.id !== 'classic-mi-csk') : matches),
    [matches, hasRealExternalMatches]
  );

  const selectMobileTab = (tab: MobileNavTab) => {
    setTopSection('live');
    setMobilePanel(tab);
    if (tab === 'live' || tab === 'scorecard' || tab === 'fanzone') {
      setDetailTab(tab);
    }
  };

  return (
    <div className="min-h-screen bg-[#f1f4f3] pb-20 lg:pb-10">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-[#064e3b] focus:shadow-lg"
      >
        Skip to live scoreboard
      </a>
      {/* Cricbuzz-Inspired Dark-Green / Slate Top Header */}
      <header className="sticky top-0 z-30 bg-gradient-to-r from-[#006b4f] via-[#064e3b] to-[#0b241f] text-white shadow-sm">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-6 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => {
              setTopSection('live');
              setDetailTab('live');
              setMobilePanel('live');
            }}
            className="font-display text-2xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0"
          >
            Krikbuzz Live
          </button>

          <nav
            className="hidden items-center gap-6 text-sm font-medium text-emerald-100/85 md:flex"
            aria-label="Primary navigation"
          >
            {(
              [
                { id: 'live', label: 'Live Scores' },
                { id: 'upcoming', label: 'Upcoming' },
                { id: 'schedule', label: 'Schedule' },
                { id: 'stats', label: 'News/Stats' },
              ] as const
            ).map((nav) => (
              <button
                key={nav.id}
                type="button"
                aria-current={topSection === nav.id ? 'page' : undefined}
                onClick={() => setTopSection(nav.id)}
                className={`whitespace-nowrap shrink-0 py-1 transition hover:text-white ${
                  topSection === nav.id
                    ? 'font-semibold text-white underline decoration-emerald-300 decoration-2 underline-offset-8'
                    : ''
                }`}
              >
                {nav.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            {user?.role === 'admin' && (
              <button
                type="button"
                onClick={() => void handleSyncNow()}
                disabled={syncingMatches}
                aria-label={
                  syncingMatches
                    ? 'Syncing live and upcoming matches'
                    : 'Sync Now: refresh live and upcoming matches'
                }
                title="Refresh live and upcoming matches from CricketData.org"
                className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-emerald-300/35 bg-emerald-400/15 px-3 text-xs font-semibold text-white transition hover:bg-emerald-400/25 disabled:opacity-60 whitespace-nowrap shrink-0"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${syncingMatches ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span className="hidden sm:inline">{syncingMatches ? 'Syncing...' : 'Sync Now'}</span>
              </button>
            )}
            {user ? (
              <button
                type="button"
                onClick={handleLogout}
                aria-label={`Sign out ${user.name}`}
                title={`Signed in as ${user.email} (${user.role}) — click to sign out`}
                className="inline-flex min-h-[38px] items-center gap-2 rounded-lg bg-white/15 px-3 text-xs font-semibold text-white transition hover:bg-white/25 whitespace-nowrap shrink-0"
              >
                <span className="max-w-[110px] truncate">{user.name}</span>
                <LogOut className="h-3.5 w-3.5 text-emerald-100" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setAuthInitialTab('login');
                  setAuthModalOpen(true);
                }}
                className="min-h-[38px] rounded-lg bg-white px-4 text-xs font-bold text-[#064e3b] transition hover:bg-emerald-50 whitespace-nowrap shrink-0"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Scrollable Featured Matches Ticker */}
      <FeaturedTicker
        matches={visibleLocalMatches}
        activeMatchId={activeMatchId}
        onSelectMatch={handleSelectMatch}
        externalMatches={externalMatches}
        liveExternalMatches={cricketFeed.live}
        recentExternalMatches={cricketFeed.recent}
        onSelectExternal={() => {
          setTopSection('live');
          setDetailTab('live');
          setMobilePanel('live');
        }}
      />

      {/* Mobile Secondary Section Switcher */}
      <div className="border-b border-slate-200 bg-white md:hidden">
        <div className="mx-auto grid max-w-7xl grid-cols-4 text-xs font-semibold">
          {(
            [
              { id: 'live', label: 'Live' },
              { id: 'upcoming', label: 'Upcoming' },
              { id: 'schedule', label: 'Schedule' },
              { id: 'stats', label: 'Stats' },
            ] as const
          ).map((nav) => (
            <button
              key={nav.id}
              type="button"
              aria-current={topSection === nav.id ? 'page' : undefined}
              onClick={() => setTopSection(nav.id)}
              className={`min-h-[40px] whitespace-nowrap border-b-2 transition ${
                topSection === nav.id
                  ? 'border-emerald-700 text-emerald-800'
                  : 'border-transparent text-slate-600'
              }`}
            >
              {nav.label}
            </button>
          ))}
        </div>
      </div>

      {/* Main Content */}
      <main id="main-content" className="mx-auto max-w-7xl px-4 py-4 sm:px-6 sm:py-6">
        {topSection === 'upcoming' ? (
          <UpcomingMatchesView
            matches={cricketFeed.upcoming}
            lastSyncAt={cricketFeed.lastUpcomingSyncAt}
            configured={cricketFeed.configured}
            quotaExceeded={cricketFeed.quotaExceeded}
            onOpenDemo={() => setTopSection('live')}
            isAdmin={user?.role === 'admin'}
            syncing={syncingMatches}
            onSyncNow={() => void handleSyncNow()}
          />
        ) : topSection === 'schedule' ? (
          <ScheduleView
            matches={visibleLocalMatches}
            activeMatchId={activeMatchId}
            onSelectMatch={handleSelectMatch}
            upcomingMatches={cricketFeed.upcoming}
          />
        ) : topSection === 'stats' ? (
          <NewsStatsView
            scorecard={scorecard}
            summaries={summaries}
            matchTitle={match?.title || 'Live Match'}
            onBackToLive={() => setTopSection('live')}
          />
        ) : loadError ? (
          <div className="rounded-2xl border border-rose-200 bg-white p-8 text-center">
            <AlertCircle className="mx-auto h-7 w-7 text-rose-600" aria-hidden="true" />
            <h2 className="mt-2 font-display text-xl font-bold text-slate-900">
              Unable to load match
            </h2>
            <p className="mt-1 text-sm text-slate-600">{loadError}</p>
            <button
              type="button"
              onClick={() => void loadMatch(activeMatchId)}
              className="mt-4 rounded-xl bg-[#064e3b] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-900"
            >
              Retry
            </button>
          </div>
        ) : !match || !scorecard ? (
          <div className="space-y-4">
            <div className="h-56 animate-pulse rounded-2xl bg-slate-200" />
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="h-80 animate-pulse rounded-2xl bg-slate-200 lg:col-span-8" />
              <div className="h-80 animate-pulse rounded-2xl bg-slate-200 lg:col-span-4" />
            </div>
          </div>
        ) : (
          <div className="space-y-5">
            {/* Score Banner */}
            <ScoreboardHero
              match={match}
              scorecard={scorecard}
              selectedInnings={selectedInnings}
              onSelectInnings={setSelectedInnings}
              connectionStatus={wsStatus}
              viewers={viewers}
              isOnline={isOnline}
              alertsEnabled={alertsEnabled}
              onToggleAlerts={() => void handleToggleAlerts()}
              canInstall={isInstallable}
              isIOS={isIOS}
              onInstall={() => void handleInstallClick()}
              winProbability={winProbability}
            />

            {/* Live FOUR / SIX / WICKET Highlight Banner */}
            {eventBanner && (
              <div
                key={eventBanner.id}
                role="status"
                aria-live="polite"
                aria-atomic="true"
                className={`animate-event-banner flex flex-wrap items-center justify-center gap-x-3 gap-y-1 rounded-xl px-5 py-3 text-center text-white shadow-md ${
                  eventBanner.tone === 'wicket'
                    ? 'bg-gradient-to-r from-rose-700 to-rose-600'
                    : eventBanner.tone === 'six'
                      ? 'bg-gradient-to-r from-purple-700 to-indigo-600'
                      : 'bg-gradient-to-r from-emerald-700 to-emerald-600'
                }`}
              >
                <span className="font-display text-2xl font-extrabold tracking-wide">
                  {eventBanner.label}
                </span>
                <span className="text-sm font-medium text-white/95">{eventBanner.detail}</span>
              </div>
            )}

            {/* Match Detail Center Tabs (Live | Scorecard | Overs & Graphs | Fan Zone) */}
            <div className="no-scrollbar flex items-center gap-1 overflow-x-auto border-b border-slate-200">
              {(
                [
                  { id: 'live', label: 'Live', icon: Activity },
                  { id: 'scorecard', label: 'Scorecard', icon: BarChart3 },
                  { id: 'graphs', label: 'Overs & Graphs', icon: LineChart },
                  { id: 'fanzone', label: 'Fan Zone', icon: MessageSquare },
                ] as const
              ).map(({ id, label, icon: Icon }) => {
                const desktopActive = detailTab === id;
                const mobileActive = mobilePanel === id;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={desktopActive ? 'true' : undefined}
                    onClick={() => {
                      setDetailTab(id);
                      setMobilePanel(id);
                    }}
                    className={`inline-flex min-h-[44px] shrink-0 items-center gap-2 whitespace-nowrap border-b-2 px-4 text-sm font-semibold transition ${
                      desktopActive
                        ? 'lg:border-emerald-700 lg:text-emerald-800'
                        : 'lg:border-transparent lg:text-slate-600 lg:hover:text-slate-900'
                    } ${
                      mobileActive
                        ? 'border-emerald-700 text-emerald-800'
                        : 'border-transparent text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>

            {/* Desktop 12-Column Layout */}
            <div className="hidden gap-6 lg:grid lg:grid-cols-12 lg:items-start">
              <div className="space-y-4 lg:col-span-8">
                {detailTab === 'live' && (
                  <>
                    <RealScoresStrip
                      liveMatches={cricketFeed.live}
                      recentMatches={cricketFeed.recent}
                      lastSyncAt={cricketFeed.lastCurrentSyncAt}
                      quotaExceeded={cricketFeed.quotaExceeded}
                    />
                    <BallFeed
                      balls={balls}
                      scorecard={scorecard}
                      summaries={summaries}
                      user={user}
                      onSimulate={handleSimulateBall}
                      loading={loading}
                    />
                  </>
                )}
                {detailTab === 'scorecard' && <FullScorecardView scorecard={scorecard} />}
                {detailTab === 'graphs' && (
                  <OversGraphsView
                    match={match}
                    scorecard={scorecard}
                    selectedInnings={selectedInnings}
                    onSelectInnings={setSelectedInnings}
                  />
                )}
                {detailTab === 'fanzone' && (
                  <FanZonePanel
                    match={match}
                    poll={poll}
                    messages={chat}
                    user={user}
                    chatError={chatError}
                    onClearChatError={() => setChatError(null)}
                    onVoteWs={sendPollVote}
                    onPollUpdated={setPoll}
                    onSendWsChat={sendWsChat}
                    onMessageAccepted={(msg) =>
                      setChat((prev) =>
                        prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-49), msg]
                      )
                    }
                  />
                )}
              </div>

              {/* Sticky Companion Rail (Predict / Board / Ask) */}
              <aside className="space-y-4 lg:col-span-4 lg:sticky lg:top-20" aria-label="Match companion">
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-200/80 p-1">
                  {(
                    [
                      { id: 'predict', label: 'Predict', icon: Target },
                      { id: 'leaderboard', label: 'Board', icon: Trophy },
                      { id: 'ask', label: 'Ask Match', icon: Mic },
                    ] as const
                  ).map(({ id, label, icon: Icon }) => (
                    <button
                      key={id}
                      type="button"
                      aria-current={sideTab === id ? 'true' : undefined}
                      onClick={() => setSideTab(id)}
                      className={`inline-flex min-h-[38px] items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2 text-xs font-semibold transition ${
                        sideTab === id
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{label}</span>
                    </button>
                  ))}
                </div>

                {sideTab === 'predict' && (
                  <PredictionsPanel
                    scorecard={scorecard}
                    predictions={predictions}
                    distribution={distribution}
                    user={user}
                    onRequestAuth={() => setAuthModalOpen(true)}
                    onSubmit={handleSubmitPrediction}
                  />
                )}
                {sideTab === 'leaderboard' && (
                  <LeaderboardPanel entries={leaderboard} currentUser={user} />
                )}
                {sideTab === 'ask' && <AskMatchPanel matchId={activeMatchId} />}
              </aside>
            </div>

            {/* Mobile Single-Column View */}
            <div className="space-y-4 lg:hidden">
              {mobilePanel === 'live' && (
                <>
                  <RealScoresStrip
                    liveMatches={cricketFeed.live}
                    recentMatches={cricketFeed.recent}
                    lastSyncAt={cricketFeed.lastCurrentSyncAt}
                    quotaExceeded={cricketFeed.quotaExceeded}
                  />
                  <BallFeed
                    balls={balls}
                    scorecard={scorecard}
                    summaries={summaries}
                    user={user}
                    onSimulate={handleSimulateBall}
                    loading={loading}
                  />
                </>
              )}
              {mobilePanel === 'scorecard' && <FullScorecardView scorecard={scorecard} />}
              {mobilePanel === 'graphs' && (
                <OversGraphsView
                  match={match}
                  scorecard={scorecard}
                  selectedInnings={selectedInnings}
                  onSelectInnings={setSelectedInnings}
                />
              )}
              {mobilePanel === 'predict' && (
                <div className="space-y-4">
                  <PredictionsPanel
                    scorecard={scorecard}
                    predictions={predictions}
                    distribution={distribution}
                    user={user}
                    onRequestAuth={() => setAuthModalOpen(true)}
                    onSubmit={handleSubmitPrediction}
                  />
                  <LeaderboardPanel entries={leaderboard} currentUser={user} />
                </div>
              )}
              {mobilePanel === 'ask' && <AskMatchPanel matchId={activeMatchId} />}
              {mobilePanel === 'fanzone' && (
                <FanZonePanel
                  match={match}
                  poll={poll}
                  messages={chat}
                  user={user}
                  chatError={chatError}
                  onClearChatError={() => setChatError(null)}
                  onVoteWs={sendPollVote}
                  onPollUpdated={setPoll}
                  onSendWsChat={sendWsChat}
                  onMessageAccepted={(msg) =>
                    setChat((prev) =>
                      prev.some((m) => m.id === msg.id) ? prev : [...prev.slice(-49), msg]
                    )
                  }
                />
              )}
            </div>
          </div>
        )}
      </main>

      {/* Mobile Fixed Bottom Thumb Navigation Bar */}
      <nav
        aria-label="Mobile navigation"
        className="fixed bottom-0 left-0 right-0 z-40 border-t border-slate-200 bg-white/95 pb-safe backdrop-blur-md lg:hidden"
      >
        <div className="grid h-15 grid-cols-5 items-center">
          {(
            [
              { id: 'live', label: 'Live', icon: Activity },
              { id: 'scorecard', label: 'Score', icon: BarChart3 },
              { id: 'predict', label: 'Predict', icon: Target },
              { id: 'ask', label: 'Ask', icon: Mic },
              { id: 'fanzone', label: 'Fan', icon: MessageSquare },
            ] as const
          ).map(({ id, label, icon: Icon }) => {
            const active = topSection === 'live' && mobilePanel === id;
            return (
              <button
                key={id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => selectMobileTab(id)}
                className={`flex min-h-[48px] flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition ${
                  active ? 'text-emerald-800' : 'text-slate-500'
                }`}
              >
                <Icon className="h-5 w-5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Subtle Info Toast */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed left-1/2 top-16 z-50 w-[92vw] max-w-md -translate-x-1/2 rounded-xl px-4 py-3 text-center text-sm font-semibold shadow-xl transition ${
            toast.tone === 'wicket' ? 'bg-rose-600 text-white' : 'bg-[#0b241f] text-white'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* iOS Install Guide */}
      {showIOSGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Install on iPhone or iPad"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowIOSGuide(false);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
            <h3 className="font-display text-xl font-bold text-slate-900">
              Install on iPhone / iPad
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-600">
              1. Tap the <strong>Share</strong> button in Safari.
              <br />
              2. Scroll down and select <strong>Add to Home Screen</strong>.
            </p>
            <button
              type="button"
              onClick={() => setShowIOSGuide(false)}
              className="mt-4 h-11 w-full rounded-xl bg-[#064e3b] text-sm font-semibold text-white"
            >
              Got it
            </button>
          </div>
        </div>
      )}

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
        initialTab={authInitialTab}
      />
    </div>
  );
}
