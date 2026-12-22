import type { MatchListItem } from '../lib/api.ts';
import type { ExternalMatch } from '../shared/types.ts';
import { TeamCrest } from './TeamCrest.tsx';

interface FeaturedTickerProps {
  matches: MatchListItem[];
  activeMatchId: string;
  onSelectMatch: (matchId: string) => void;
  externalMatches?: Array<{ name: string; status: string; score: string }>;
  liveExternalMatches?: ExternalMatch[];
  recentExternalMatches?: ExternalMatch[];
  onSelectExternal?: () => void;
}

export function FeaturedTicker({
  matches,
  activeMatchId,
  onSelectMatch,
  externalMatches = [],
  liveExternalMatches = [],
  recentExternalMatches = [],
  onSelectExternal,
}: FeaturedTickerProps) {
  const realCards = [...liveExternalMatches, ...recentExternalMatches].slice(0, 6);
  const showLegacyExternal = realCards.length === 0 && externalMatches.length > 0;

  if (matches.length === 0 && realCards.length === 0 && !showLegacyExternal) return null;

  return (
    <section
      aria-label="Featured matches"
      className="border-b border-slate-800 bg-[#0d1f1b] text-white"
    >
      <div className="no-scrollbar mx-auto flex max-w-7xl items-stretch gap-3 overflow-x-auto px-4 py-2.5 sm:px-6">
        <div className="hidden shrink-0 items-center pr-1 text-[11px] font-semibold tracking-wide text-emerald-300 sm:flex">
          Featured
        </div>

        {matches.map((m) => {
          const isActive = m.id === activeMatchId;
          const inn1 = m.scorecard?.innings.find((i) => i.innings === 1);
          const inn2 = m.scorecard?.innings.find((i) => i.innings === 2);
          const statusLabel =
            m.status === 'live' ? 'LIVE' : m.status === 'upcoming' ? 'UPCOMING' : 'RESULT';

          return (
            <button
              key={m.id}
              type="button"
              onClick={() => onSelectMatch(m.id)}
              aria-current={isActive ? 'true' : undefined}
              className={`group flex min-w-[235px] shrink-0 flex-col justify-between rounded-xl border px-3.5 py-2.5 text-left transition ${
                isActive
                  ? 'border-emerald-400/70 bg-white text-slate-900 shadow-sm'
                  : 'border-white/10 bg-white/[0.06] text-white hover:bg-white/[0.11]'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className={`truncate font-medium ${isActive ? 'text-slate-500' : 'text-slate-300'}`}>
                  {m.format} · {m.city}
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold tracking-wide ${
                    m.status === 'live'
                      ? isActive
                        ? 'bg-rose-50 text-rose-700'
                        : 'bg-rose-500/20 text-rose-300'
                      : m.status === 'upcoming'
                        ? isActive
                          ? 'bg-amber-50 text-amber-800'
                          : 'bg-amber-500/20 text-amber-300'
                        : isActive
                          ? 'bg-slate-100 text-slate-700'
                          : 'bg-white/10 text-slate-200'
                  }`}
                >
                  {m.status === 'live' && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse"
                      aria-hidden="true"
                    />
                  )}
                  {statusLabel}
                </span>
              </div>

              <div className="mt-2 space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-xs font-semibold">
                    <TeamCrest code={m.teamA.code} color={m.teamA.color} size="sm" />
                    <span>{m.teamA.code}</span>
                  </span>
                  <span className={`font-mono text-xs font-semibold tabular-nums ${isActive ? 'text-slate-900' : 'text-white'}`}>
                    {inn1 ? `${inn1.runs}/${inn1.wickets} (${inn1.overs})` : 'Yet to bat'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="flex items-center gap-2 text-xs font-semibold">
                    <TeamCrest code={m.teamB.code} color={m.teamB.color} size="sm" />
                    <span>{m.teamB.code}</span>
                  </span>
                  <span className={`font-mono text-xs font-semibold tabular-nums ${isActive ? 'text-slate-900' : 'text-white'}`}>
                    {inn2 ? `${inn2.runs}/${inn2.wickets} (${inn2.overs})` : 'Yet to bat'}
                  </span>
                </div>
              </div>

              <p
                className={`mt-2 truncate text-[11px] ${
                  isActive
                    ? m.scorecard?.resultText
                      ? 'font-medium text-emerald-700'
                      : 'text-slate-600'
                    : m.scorecard?.resultText
                      ? 'text-emerald-300'
                      : 'text-slate-300'
                }`}
              >
                {m.scorecard?.resultText
                  ? m.scorecard.resultText
                  : m.scorecard?.runsNeeded !== null && m.scorecard?.runsNeeded !== undefined && m.scorecard.ballsRemaining !== null
                    ? `${m.teamB.code} need ${m.scorecard.runsNeeded} in ${m.scorecard.ballsRemaining}b`
                    : m.toss}
              </p>
            </button>
          );
        })}

        {realCards.map((em) => {
          const teamA = em.teamInfo[0] || {
            name: em.teams[0] || 'Team A',
            shortname: (em.teams[0] || 'TMA').slice(0, 3).toUpperCase(),
          };
          const teamB = em.teamInfo[1] || {
            name: em.teams[1] || 'Team B',
            shortname: (em.teams[1] || 'TMB').slice(0, 3).toUpperCase(),
          };
          const scoreA = em.score[0];
          const scoreB = em.score[1];
          const isLive = em.category === 'live';

          return (
            <button
              key={`real_${em.id}`}
              type="button"
              onClick={onSelectExternal}
              className="flex min-w-[235px] shrink-0 flex-col justify-between rounded-xl border border-emerald-400/25 bg-emerald-950/50 px-3.5 py-2.5 text-left transition hover:bg-emerald-900/50"
            >
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="truncate font-medium text-emerald-200">
                  {em.matchType} · {em.venue}
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono font-semibold ${
                    isLive ? 'bg-rose-500/20 text-rose-300' : 'bg-white/10 text-slate-200'
                  }`}
                >
                  {isLive && (
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
                  )}
                  {isLive ? 'LIVE' : 'RESULT'}
                </span>
              </div>

              <div className="mt-2 space-y-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-white">
                    <TeamCrest code={teamA.shortname} imgUrl={teamA.img} size="sm" />
                    <span className="truncate">{teamA.shortname}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs font-semibold text-emerald-100 tabular-nums">
                    {scoreA ? `${scoreA.r}/${scoreA.w} (${scoreA.o})` : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-xs font-semibold text-white">
                    <TeamCrest code={teamB.shortname} imgUrl={teamB.img} size="sm" />
                    <span className="truncate">{teamB.shortname}</span>
                  </span>
                  <span className="shrink-0 font-mono text-xs font-semibold text-emerald-100 tabular-nums">
                    {scoreB ? `${scoreB.r}/${scoreB.w} (${scoreB.o})` : '—'}
                  </span>
                </div>
              </div>

              <p className="mt-2 truncate text-[11px] text-emerald-200/90">{em.status}</p>
            </button>
          );
        })}

        {showLegacyExternal &&
          externalMatches.map((em, idx) => (
            <div
              key={`ext_${em.name}_${idx}`}
              className="flex min-w-[230px] shrink-0 flex-col justify-between rounded-xl border border-emerald-400/25 bg-emerald-950/50 px-3.5 py-2.5 text-left"
            >
              <div className="flex items-center justify-between gap-2 text-[10px]">
                <span className="truncate font-medium text-emerald-200">Live Feed</span>
                <span className="inline-flex shrink-0 items-center gap-1 rounded bg-rose-500/20 px-1.5 py-0.5 font-mono font-semibold text-rose-300">
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
                  LIVE
                </span>
              </div>
              <p className="mt-1.5 truncate text-xs font-semibold text-white">{em.name}</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-emerald-100 tabular-nums">{em.score}</p>
              <p className="mt-1 truncate text-[10px] text-slate-300">{em.status}</p>
            </div>
          ))}
      </div>
    </section>
  );
}
