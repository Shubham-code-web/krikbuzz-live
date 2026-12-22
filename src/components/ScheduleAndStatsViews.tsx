import { Calendar, CalendarClock, MapPin, Trophy, ArrowRight } from 'lucide-react';
import type { MatchListItem } from '../lib/api.ts';
import type { ExternalMatch, InningsSummary, Scorecard } from '../shared/types.ts';
import { TeamCrest } from './TeamCrest.tsx';

interface ScheduleViewProps {
  matches: MatchListItem[];
  activeMatchId: string;
  onSelectMatch: (matchId: string) => void;
  upcomingMatches?: ExternalMatch[];
}

export function ScheduleView({
  matches,
  activeMatchId,
  onSelectMatch,
  upcomingMatches = [],
}: ScheduleViewProps) {
  const sortedUpcoming = [...upcomingMatches].sort((a, b) =>
    (a.dateTimeGMT || '9999').localeCompare(b.dateTimeGMT || '9999')
  );

  return (
    <section className="space-y-6" aria-label="Match schedule and results">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900">
            Schedule &amp; Results
          </h1>
          <p className="mt-0.5 text-sm text-slate-600">
            Live match centre plus all upcoming scheduled fixtures sorted nearest-first.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {matches.map((m) => {
          const inn1 = m.scorecard?.innings.find((i) => i.innings === 1);
          const inn2 = m.scorecard?.innings.find((i) => i.innings === 2);
          const active = m.id === activeMatchId;
          return (
            <button
              key={m.id}
              type="button"
              onClick={() => onSelectMatch(m.id)}
              className={`flex flex-col rounded-2xl border bg-white p-5 text-left shadow-2xs transition hover:border-emerald-600 ${
                active ? 'border-emerald-600 ring-1 ring-emerald-600/20' : 'border-slate-200'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{m.format} · {m.venue}, {m.city}</span>
                </span>
                <span className={`font-semibold ${m.status === 'live' ? 'text-rose-600' : 'text-slate-600'}`}>
                  {m.status === 'live' ? 'LIVE' : m.status === 'upcoming' ? 'UPCOMING' : 'RESULT'}
                </span>
              </div>

              <h2 className="mt-2 font-display text-xl font-bold text-slate-900">{m.title}</h2>

              <div className="mt-4 w-full space-y-2 border-t border-slate-100 pt-3">
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2 font-semibold text-slate-900">
                    <TeamCrest code={m.teamA.code} color={m.teamA.color} size="sm" />
                    {m.teamA.name}
                  </span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {inn1 ? `${inn1.runs}/${inn1.wickets} (${inn1.overs})` : 'Yet to bat'}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="flex items-center gap-2 font-semibold text-slate-900">
                    <TeamCrest code={m.teamB.code} color={m.teamB.color} size="sm" />
                    {m.teamB.name}
                  </span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {inn2 ? `${inn2.runs}/${inn2.wickets} (${inn2.overs})` : 'Yet to bat'}
                  </span>
                </div>
              </div>

              <div className="mt-4 flex w-full items-center justify-between text-xs">
                <span className={m.scorecard?.resultText ? 'font-semibold text-emerald-700' : 'text-slate-500'}>
                  {m.scorecard?.resultText || m.toss}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-emerald-700">
                  Open <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {sortedUpcoming.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Upcoming Fixtures ({sortedUpcoming.length})
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {sortedUpcoming.map((m) => {
              const teamA = m.teamInfo[0] || {
                name: m.teams[0] || 'Team A',
                shortname: (m.teams[0] || 'TMA').slice(0, 3).toUpperCase(),
              };
              const teamB = m.teamInfo[1] || {
                name: m.teams[1] || 'Team B',
                shortname: (m.teams[1] || 'TMB').slice(0, 3).toUpperCase(),
              };
              return (
                <article
                  key={`sched_up_${m.id}`}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="rounded bg-emerald-50 px-2 py-0.5 font-semibold uppercase text-emerald-800">
                      {m.matchType}
                    </span>
                    <span className="font-semibold uppercase text-amber-700">UPCOMING</span>
                  </div>
                  <h3 className="mt-2 font-display text-lg font-bold text-slate-900">{m.name}</h3>
                  <div className="mt-3 flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-3 py-2.5 text-sm font-semibold text-slate-900">
                    <span className="flex min-w-0 items-center gap-2">
                      <TeamCrest code={teamA.shortname} imgUrl={teamA.img} size="sm" />
                      <span className="truncate">{teamA.name}</span>
                    </span>
                    <span className="text-[11px] font-bold text-slate-400">VS</span>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-right">{teamB.name}</span>
                      <TeamCrest code={teamB.shortname} imgUrl={teamB.img} size="sm" />
                    </span>
                  </div>
                  <div className="mt-3 space-y-1 text-xs text-slate-600">
                    <p className="flex items-center gap-1.5">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden="true" />
                      <span className="truncate">{m.venue}</span>
                    </p>
                    <p className="flex items-center gap-1.5 font-medium text-slate-800">
                      <CalendarClock className="h-3.5 w-3.5 shrink-0 text-emerald-700" aria-hidden="true" />
                      <span>{m.startTimeIST || 'Schedule TBC'}</span>
                    </p>
                  </div>
                </article>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

interface StatsViewProps {
  scorecard: Scorecard | null;
  summaries: InningsSummary[];
  matchTitle: string;
  onBackToLive: () => void;
}

export function NewsStatsView({ scorecard, summaries, matchTitle, onBackToLive }: StatsViewProps) {
  const allBatters = scorecard ? scorecard.innings.flatMap((i) => i.batters.map((b) => ({ ...b, team: i.battingCode }))) : [];
  const allBowlers = scorecard ? scorecard.innings.flatMap((i) => i.bowlers.map((b) => ({ ...b, team: i.bowlingCode }))) : [];

  const topBatters = [...allBatters].sort((a, b) => b.runs - a.runs || b.strikeRate - a.strikeRate).slice(0, 5);
  const topBowlers = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.economy - b.economy).slice(0, 5);

  return (
    <section className="space-y-5" aria-label="Match stats and summaries">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-extrabold tracking-tight text-slate-900">
            Stats &amp; Match Highlights
          </h1>
          <p className="mt-0.5 text-sm text-slate-600">{matchTitle}</p>
        </div>
        <button
          type="button"
          onClick={onBackToLive}
          className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-semibold text-white transition hover:bg-emerald-800 whitespace-nowrap"
        >
          Back to Live Centre
        </button>
      </div>

      {summaries.length > 0 && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {summaries.map((sum) => (
            <article key={sum.id} className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
              <p className="text-xs font-semibold text-emerald-700">Innings {sum.innings} Report</p>
              <h2 className="mt-1 font-display text-xl font-bold text-slate-900">{sum.headline}</h2>
              <ul className="mt-3 space-y-1.5 text-sm text-slate-600">
                {sum.highlights.map((h, i) => (
                  <li key={i} className="flex items-start gap-2.5">
                    <span className="font-mono text-xs font-semibold text-slate-400 tabular-nums">0{i + 1}</span>
                    <span>{h}</span>
                  </li>
                ))}
              </ul>
            </article>
          ))}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-3.5">
            <Trophy className="h-4 w-4 text-emerald-700" aria-hidden="true" />
            <h2 className="font-display text-xl font-bold text-slate-900">Top Run Scorers</h2>
          </div>
          {topBatters.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No batting stats yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {topBatters.map((b, i) => (
                <li key={`${b.team}_${b.name}_${i}`} className="flex items-center justify-between px-5 py-3 text-sm">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-5 font-mono text-xs font-bold text-slate-400 tabular-nums">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">{b.name}</p>
                      <p className="text-xs text-slate-500">{b.team} · {b.fours}×4, {b.sixes}×6 · SR {b.strikeRate.toFixed(1)}</p>
                    </div>
                  </div>
                  <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {b.runs} <span className="text-xs font-normal text-slate-500">({b.balls})</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
          <div className="flex items-center gap-2 border-b border-slate-100 px-5 py-3.5">
            <Trophy className="h-4 w-4 text-rose-600" aria-hidden="true" />
            <h2 className="font-display text-xl font-bold text-slate-900">Top Wicket Takers</h2>
          </div>
          {topBowlers.length === 0 ? (
            <p className="p-6 text-center text-xs text-slate-500">No bowling stats yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100">
              {topBowlers.map((bw, i) => (
                <li key={`${bw.team}_${bw.name}_${i}`} className="flex items-center justify-between px-5 py-3 text-sm">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-5 font-mono text-xs font-bold text-slate-400 tabular-nums">{i + 1}</span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">{bw.name}</p>
                      <p className="text-xs text-slate-500">{bw.team} · {bw.overs} ov · Econ {bw.economy.toFixed(2)}</p>
                    </div>
                  </div>
                  <span className="font-mono text-sm font-bold text-slate-900 tabular-nums">
                    {bw.wickets}/{bw.runs}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
