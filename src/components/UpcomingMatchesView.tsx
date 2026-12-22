import { useEffect, useState } from 'react';
import { CalendarClock, MapPin, RefreshCw } from 'lucide-react';
import type { ExternalMatch } from '../shared/types.ts';
import { TeamCrest } from './TeamCrest.tsx';

interface UpcomingMatchesViewProps {
  matches: ExternalMatch[];
  lastSyncAt: string | null;
  configured: boolean;
  quotaExceeded: boolean;
  onOpenDemo: () => void;
  isAdmin?: boolean;
  syncing?: boolean;
  onSyncNow?: () => void;
}

function formatCountdown(targetIso: string | null, nowMs: number): string {
  if (!targetIso) return 'Start time TBC';
  const targetMs = Date.parse(targetIso);
  if (!Number.isFinite(targetMs)) return 'Start time TBC';
  const diff = targetMs - nowMs;
  if (diff <= 0) return 'Starting soon';

  const totalSec = Math.floor(diff / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
  return `${pad(hours)}h ${pad(minutes)}m ${pad(seconds)}s`;
}

export function UpcomingMatchesView({
  matches,
  lastSyncAt,
  configured,
  quotaExceeded,
  onOpenDemo,
  isAdmin = false,
  syncing = false,
  onSyncNow,
}: UpcomingMatchesViewProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <section className="space-y-4" aria-label="Upcoming scheduled matches">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900">
            Upcoming Matches
          </h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Scheduled fixtures sorted nearest-first with venue details, IST start times, and live countdown timers.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-500">
          {lastSyncAt && (
            <span>
              Cached{' '}
              {new Date(lastSyncAt).toLocaleTimeString('en-IN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
            </span>
          )}
          {isAdmin && onSyncNow && (
            <button
              type="button"
              onClick={onSyncNow}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-700/30 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-900 transition hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{syncing ? 'Syncing...' : 'Sync Now'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenDemo}
            className="rounded-lg bg-emerald-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 whitespace-nowrap"
          >
            Back to Live
          </button>
        </div>
      </div>

      {quotaExceeded && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs font-medium text-amber-900">
          Daily feed quota reached — showing cached schedule while the live demo match continues running.
        </div>
      )}

      {matches.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center">
          <CalendarClock className="mx-auto h-8 w-8 text-emerald-700" aria-hidden="true" />
          <h2 className="mt-3 font-display text-xl font-bold text-slate-900">
            {configured ? 'No upcoming fixtures cached yet' : 'Live cricket feed not configured'}
          </h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-slate-600">
            {configured
              ? 'Scheduled matches sync every 6 hours to preserve API quota. Check back shortly or watch the live ball-by-ball match.'
              : 'Configure CRICKET_API_KEY in server secrets to pull real scheduled fixtures from CricketData.org.'}
          </p>
          <button
            type="button"
            onClick={onOpenDemo}
            className="mt-5 rounded-xl bg-[#064e3b] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-900"
          >
            Watch Live Match
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {matches.map((m) => {
            const teamA = m.teamInfo[0] || {
              name: m.teams[0] || 'Team A',
              shortname: (m.teams[0] || 'TMA').slice(0, 3).toUpperCase(),
            };
            const teamB = m.teamInfo[1] || {
              name: m.teams[1] || 'Team B',
              shortname: (m.teams[1] || 'TMB').slice(0, 3).toUpperCase(),
            };
            const countdown = formatCountdown(m.dateTimeGMT, nowMs);

            return (
              <article
                key={m.id}
                className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs transition hover:border-emerald-600/50"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="rounded bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
                    {m.matchType}
                  </span>
                  <span className="font-mono text-xs font-bold text-amber-700 tabular-nums">
                    {countdown}
                  </span>
                </div>

                <h2 className="mt-2 font-display text-lg font-bold leading-snug text-slate-900">
                  {m.name}
                </h2>

                <div className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-slate-50 px-3.5 py-3">
                  <div className="flex min-w-0 items-center gap-2">
                    <TeamCrest code={teamA.shortname} imgUrl={teamA.img} size="md" />
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {teamA.name}
                    </span>
                  </div>
                  <span className="shrink-0 text-[11px] font-bold text-slate-400">VS</span>
                  <div className="flex min-w-0 items-center justify-end gap-2">
                    <span className="truncate text-right text-sm font-semibold text-slate-900">
                      {teamB.name}
                    </span>
                    <TeamCrest code={teamB.shortname} imgUrl={teamB.img} size="md" />
                  </div>
                </div>

                <div className="mt-4 space-y-1.5 border-t border-slate-100 pt-3 text-xs text-slate-600">
                  <div className="flex items-center gap-2">
                    <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                    <span className="truncate">{m.venue}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <CalendarClock className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
                    <span className="font-medium text-slate-800">
                      {m.startTimeIST || 'Schedule TBC'}
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
