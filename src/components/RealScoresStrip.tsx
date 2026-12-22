import type { ExternalMatch } from '../shared/types.ts';
import { TeamCrest } from './TeamCrest.tsx';

interface RealScoresStripProps {
  liveMatches: ExternalMatch[];
  recentMatches: ExternalMatch[];
  lastSyncAt: string | null;
  quotaExceeded?: boolean;
}

export function RealScoresStrip({
  liveMatches,
  recentMatches,
  lastSyncAt,
  quotaExceeded,
}: RealScoresStripProps) {
  const combined = [...liveMatches, ...recentMatches.slice(0, Math.max(0, 4 - liveMatches.length))];
  if (combined.length === 0) return null;

  return (
    <section
      aria-label="Live and recent international scores"
      className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3 sm:px-5">
        <div className="flex items-center gap-2">
          {liveMatches.length > 0 && (
            <span className="h-2 w-2 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
          )}
          <h2 className="font-display text-lg font-bold tracking-tight text-slate-900">
            Live &amp; Recent Scores
          </h2>
          <span className="text-xs font-medium text-slate-500">
            {liveMatches.length > 0 ? `${liveMatches.length} live` : `${combined.length} recent`}
          </span>
        </div>
        <span className="text-[11px] text-slate-500">
          {quotaExceeded
            ? 'Showing cached scores'
            : lastSyncAt
              ? `Synced ${new Date(lastSyncAt).toLocaleTimeString('en-IN', {
                  hour: '2-digit',
                  minute: '2-digit',
                })}`
              : 'Live cricket feed'}
        </span>
      </div>

      <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        {combined.slice(0, 4).map((m) => {
          const teamA = m.teamInfo[0] || {
            name: m.teams[0] || 'Team A',
            shortname: (m.teams[0] || 'TMA').slice(0, 3).toUpperCase(),
          };
          const teamB = m.teamInfo[1] || {
            name: m.teams[1] || 'Team B',
            shortname: (m.teams[1] || 'TMB').slice(0, 3).toUpperCase(),
          };
          const scoreA = m.score[0];
          const scoreB = m.score[1];

          return (
            <article key={m.id} className="flex flex-col justify-between p-4">
              <div className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate font-medium text-slate-500">
                  {m.matchType} · {m.venue}
                </span>
                <span
                  className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                    m.category === 'live'
                      ? 'bg-rose-50 text-rose-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {m.category === 'live' && (
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-500 animate-pulse" aria-hidden="true" />
                  )}
                  {m.category === 'live' ? 'LIVE' : 'RESULT'}
                </span>
              </div>

              <div className="mt-2.5 space-y-2">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-900">
                    <TeamCrest code={teamA.shortname} imgUrl={teamA.img} size="sm" />
                    <span className="truncate">{teamA.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {scoreA ? `${scoreA.r}/${scoreA.w} (${scoreA.o})` : '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2 text-sm font-semibold text-slate-900">
                    <TeamCrest code={teamB.shortname} imgUrl={teamB.img} size="sm" />
                    <span className="truncate">{teamB.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {scoreB ? `${scoreB.r}/${scoreB.w} (${scoreB.o})` : '—'}
                  </span>
                </div>
              </div>

              <p className="mt-2.5 truncate text-xs font-medium text-emerald-800">{m.status}</p>
            </article>
          );
        })}
      </div>
    </section>
  );
}
