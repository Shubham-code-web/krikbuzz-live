import { useMemo, useState } from 'react';
import { Play, Sparkles } from 'lucide-react';
import { formatBallLabel } from '../shared/cricket.ts';
import type { Ball, ExtraType, InningsSummary, Scorecard, User } from '../shared/types.ts';

interface BallFeedProps {
  balls: Ball[];
  scorecard: Scorecard;
  summaries: InningsSummary[];
  user: User | null;
  onSimulate: (override?: { runs?: number; extra?: ExtraType; wicket?: boolean }) => Promise<void>;
  loading: boolean;
}

/**
 * Circular delivery badge styling matching requested Cricbuzz palette:
 * - green 4, purple 6, red W, neutral 0/1/2/3, sky extras
 */
function outcomeCircleClass(ball: Ball): string {
  if (ball.wicket) return 'bg-rose-600 text-white font-bold';
  if (ball.batRuns === 6) return 'bg-purple-600 text-white font-bold';
  if (ball.batRuns === 4) return 'bg-emerald-600 text-white font-bold';
  if (ball.extra !== 'none') return 'bg-sky-100 text-sky-900 font-semibold ring-1 ring-sky-300';
  if (ball.runs === 0) return 'bg-slate-100 text-slate-600 font-medium';
  return 'bg-slate-200 text-slate-900 font-semibold';
}

function commentaryCardClass(ball: Ball): string {
  if (ball.wicket) return 'bg-rose-50/75';
  if (ball.batRuns === 6) return 'bg-purple-50/70';
  if (ball.batRuns === 4) return 'bg-emerald-50/70';
  return 'hover:bg-slate-50/70';
}

function overTag(ball: Ball): string {
  return `${ball.over - 1}.${ball.ballInOver}`;
}

function describeBallForA11y(ball: Ball): string {
  let outcome: string;
  if (ball.wicket) {
    outcome = ball.wicketType ? `Wicket (${ball.wicketType})` : 'Wicket';
  } else if (ball.extra === 'wide') {
    outcome = `Wide, ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  } else if (ball.extra === 'noball') {
    outcome = `No ball, ${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  } else if (ball.extra === 'bye') {
    outcome = `${ball.runs} bye${ball.runs === 1 ? '' : 's'}`;
  } else if (ball.extra === 'legbye') {
    outcome = `${ball.runs} leg bye${ball.runs === 1 ? '' : 's'}`;
  } else if (ball.batRuns === 6) {
    outcome = 'Six, 6 runs';
  } else if (ball.batRuns === 4) {
    outcome = 'Four, 4 runs';
  } else if (ball.runs === 0) {
    outcome = 'Dot ball, 0 runs';
  } else {
    outcome = `${ball.runs} run${ball.runs === 1 ? '' : 's'}`;
  }
  return `Over ${overTag(ball)}: ${outcome}, ${ball.bowler} to ${ball.batter}`;
}

export function BallFeed({ balls, scorecard, summaries, user, onSimulate, loading }: BallFeedProps) {
  const [simulating, setSimulating] = useState(false);

  const handleSim = async (override?: { runs?: number; extra?: ExtraType; wicket?: boolean }) => {
    setSimulating(true);
    try {
      await onSimulate(override);
    } finally {
      setSimulating(false);
    }
  };

  // Group recent balls cleanly by cycle + innings + over for the horizontal Recent Balls timeline strip
  const groupedRecentOvers = useMemo(() => {
    const unique = Array.from(new Map(balls.map((b) => [b.seq, b])).values())
      .sort((a, b) => b.seq - a.seq)
      .slice(0, 18)
      .reverse();

    const groupMap = new Map<
      string,
      { key: string; over: number; innings: number; cycle: number; balls: Ball[] }
    >();
    const groups: Array<{
      key: string;
      over: number;
      innings: number;
      cycle: number;
      balls: Ball[];
    }> = [];

    for (const ball of unique) {
      const key = `${ball.cycle}-${ball.innings}-${ball.over}`;
      let group = groupMap.get(key);
      if (!group) {
        group = { key, over: ball.over, innings: ball.innings, cycle: ball.cycle, balls: [] };
        groupMap.set(key, group);
        groups.push(group);
      }
      group.balls.push(ball);
    }
    return groups;
  }, [balls]);

  return (
    <div className="space-y-4">
      {/* Recent Balls Horizontal Timeline Strip (grouped by over) */}
      <section
        aria-label="Recent balls timeline"
        className="rounded-2xl border border-slate-200 bg-white px-4 py-3 shadow-2xs"
      >
        <div className="no-scrollbar flex items-center gap-4 overflow-x-auto">
          <span className="shrink-0 text-xs font-semibold text-slate-500">Recent</span>
          {groupedRecentOvers.length === 0 ? (
            <span className="text-xs text-slate-400">Waiting for first delivery</span>
          ) : (
            groupedRecentOvers.map((grp, gi) => (
              <div
                key={grp.key}
                className={`flex shrink-0 items-center gap-1.5 ${
                  gi > 0 ? 'border-l border-slate-200 pl-4' : ''
                }`}
              >
                <span className="mr-0.5 font-mono text-[11px] font-semibold text-slate-400 tabular-nums">
                  Ov {grp.over}
                </span>
                <div
                  role="list"
                  aria-label={`Over ${grp.over} recent deliveries`}
                  className="flex items-center gap-1.5"
                >
                  {grp.balls.map((ball, bi) => (
                    <span
                      key={ball.id || `${ball.cycle}-${ball.seq}-${bi}`}
                      role="listitem"
                      title={`${overTag(ball)}: ${ball.batter} vs ${ball.bowler} — ${ball.commentary ?? formatBallLabel(ball)}`}
                      aria-label={describeBallForA11y(ball)}
                      className={`flex h-7 min-w-[28px] shrink-0 items-center justify-center rounded-full px-1.5 font-mono text-[11px] tabular-nums ${outcomeCircleClass(ball)}`}
                    >
                      <span aria-hidden="true">{formatBallLabel(ball)}</span>
                    </span>
                  ))}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Active Batsmen & Bowler Mini-Table */}
      <section
        aria-label="Active batters and bowler"
        className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs"
      >
        <div className="overflow-x-auto">
          <table className="w-full min-w-[440px] text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                <th className="px-4 py-2.5">Batter</th>
                <th className="px-2.5 py-2.5 text-right">R</th>
                <th className="px-2.5 py-2.5 text-right">B</th>
                <th className="px-2.5 py-2.5 text-right">4s</th>
                <th className="px-2.5 py-2.5 text-right">6s</th>
                <th className="px-4 py-2.5 text-right">SR</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {scorecard.currentBatters.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-3 text-xs text-slate-400">
                    Openers walking out to the crease.
                  </td>
                </tr>
              ) : (
                scorecard.currentBatters.slice(0, 2).map((b) => (
                  <tr key={b.name} className={b.onStrike ? 'bg-emerald-50/40' : ''}>
                    <td className="px-4 py-2.5 font-semibold text-slate-900">
                      {b.name}
                      {b.onStrike && <span className="ml-0.5 text-emerald-700">*</span>}
                    </td>
                    <td className="px-2.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">{b.runs}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-slate-600 tabular-nums">{b.balls}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-slate-600 tabular-nums">{b.fours}</td>
                    <td className="px-2.5 py-2.5 text-right font-mono text-slate-600 tabular-nums">{b.sixes}</td>
                    <td className="px-4 py-2.5 text-right font-mono text-slate-600 tabular-nums">{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="overflow-x-auto border-t border-slate-200">
          <table className="w-full min-w-[440px] text-left text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-slate-100 bg-slate-50/80 text-[11px] font-semibold text-slate-500">
                <th className="px-4 py-2">Bowler</th>
                <th className="px-2.5 py-2 text-right">O</th>
                <th className="px-2.5 py-2 text-right">M</th>
                <th className="px-2.5 py-2 text-right">R</th>
                <th className="px-2.5 py-2 text-right">W</th>
                <th className="px-4 py-2 text-right">ECON</th>
              </tr>
            </thead>
            <tbody>
              {scorecard.currentBowler ? (
                <tr>
                  <td className="px-4 py-2.5 font-semibold text-slate-900">
                    {scorecard.currentBowler.name}
                    <span className="ml-0.5 text-emerald-700">*</span>
                  </td>
                  <td className="px-2.5 py-2.5 text-right font-mono text-slate-700 tabular-nums">{scorecard.currentBowler.overs}</td>
                  <td className="px-2.5 py-2.5 text-right font-mono text-slate-600 tabular-nums">{scorecard.currentBowler.maidens}</td>
                  <td className="px-2.5 py-2.5 text-right font-mono text-slate-600 tabular-nums">{scorecard.currentBowler.runs}</td>
                  <td className="px-2.5 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums">{scorecard.currentBowler.wickets}</td>
                  <td className="px-4 py-2.5 text-right font-mono text-slate-600 tabular-nums">{scorecard.currentBowler.economy.toFixed(2)}</td>
                </tr>
              ) : (
                <tr>
                  <td colSpan={6} className="px-4 py-3 text-xs text-slate-400">—</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Admin-only quick ball simulator bar */}
      {user?.role === 'admin' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 shadow-2xs">
          <span className="text-xs font-semibold text-slate-700">Operator controls</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={simulating}
              onClick={() => handleSim()}
              aria-label="Simulate next ball"
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-[#0b241f] px-3 text-xs font-semibold text-white transition hover:bg-emerald-900 disabled:opacity-50 whitespace-nowrap"
            >
              <Play className="h-3 w-3" aria-hidden="true" />
              Next Ball
            </button>
            <button
              type="button"
              disabled={simulating}
              onClick={() => handleSim({ runs: 4 })}
              aria-label="Simulate 4 runs"
              className="min-h-[36px] rounded-lg bg-emerald-50 px-2.5 text-xs font-semibold text-emerald-800 transition hover:bg-emerald-100 disabled:opacity-50"
            >
              4
            </button>
            <button
              type="button"
              disabled={simulating}
              onClick={() => handleSim({ runs: 6 })}
              aria-label="Simulate 6 runs"
              className="min-h-[36px] rounded-lg bg-purple-50 px-2.5 text-xs font-semibold text-purple-800 transition hover:bg-purple-100 disabled:opacity-50"
            >
              6
            </button>
            <button
              type="button"
              disabled={simulating}
              onClick={() => handleSim({ wicket: true })}
              aria-label="Simulate wicket"
              className="min-h-[36px] rounded-lg bg-rose-50 px-2.5 text-xs font-semibold text-rose-800 transition hover:bg-rose-100 disabled:opacity-50"
            >
              Wicket
            </button>
            <button
              type="button"
              disabled={simulating}
              onClick={() => handleSim({ extra: 'wide', runs: 1 })}
              aria-label="Simulate wide"
              className="min-h-[36px] rounded-lg bg-sky-50 px-2.5 text-xs font-semibold text-sky-800 transition hover:bg-sky-100 disabled:opacity-50"
            >
              Wide
            </button>
          </div>
        </div>
      )}

      {/* G2: Innings Summaries with 3 highlights */}
      {summaries.map((sum) => (
        <article key={sum.id} className="rounded-2xl border border-emerald-200 bg-white p-5 shadow-2xs">
          <div className="flex items-center gap-2 text-xs font-semibold text-emerald-700">
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Innings {sum.innings} Summary</span>
          </div>
          <h3 className="mt-1.5 font-display text-xl font-bold text-slate-900 text-balance">
            {sum.headline}
          </h3>
          <ul className="mt-3 space-y-1.5 text-sm text-slate-600">
            {sum.highlights.map((hl, idx) => (
              <li key={idx} className="flex items-start gap-2.5">
                <span className="mt-0.5 font-mono text-xs font-semibold text-slate-400 tabular-nums">
                  0{idx + 1}
                </span>
                <span>{hl}</span>
              </li>
            ))}
          </ul>
        </article>
      ))}

      {/* Ball-by-Ball Commentary Feed */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
          <h2 className="font-display text-xl font-bold text-slate-900">Ball-by-Ball Commentary</h2>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'}
          </span>
        </div>

        {loading ? (
          <div className="space-y-4 p-5">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="flex animate-pulse gap-3.5">
                <div className="h-8 w-8 rounded-full bg-slate-200" />
                <div className="flex-1 space-y-2 py-0.5">
                  <div className="h-3 w-1/3 rounded bg-slate-200" />
                  <div className="h-3 w-5/6 rounded bg-slate-100" />
                </div>
              </div>
            ))}
          </div>
        ) : balls.length === 0 ? (
          <div className="p-8 text-center">
            <p className="text-sm font-medium text-slate-700">Waiting for the first delivery</p>
            <p className="mt-1 text-xs text-slate-500">
              Live ball-by-ball updates appear here automatically as soon as the over starts.
            </p>
          </div>
        ) : (
          <ul
            className="divide-y divide-slate-100"
            aria-label="Ball-by-ball commentary updates"
            aria-live="polite"
            aria-relevant="additions"
          >
            {balls.map((ball, index) => {
              const eventTag = ball.wicket
                ? 'WICKET'
                : ball.batRuns === 6
                  ? 'SIX'
                  : ball.batRuns === 4
                    ? 'FOUR'
                    : null;

              return (
                <li
                  key={ball.id || `${ball.cycle}-${ball.seq}-${index}`}
                  className={`flex items-start gap-3.5 px-5 py-4 transition ${commentaryCardClass(ball)} ${
                    index === 0 ? 'animate-ball-arrive' : ''
                  }`}
                >
                  <div className="flex w-11 shrink-0 flex-col items-center gap-1 pt-0.5">
                    <span className="font-mono text-xs font-bold text-slate-700 tabular-nums">
                      {overTag(ball)}
                    </span>
                    <span
                      className={`flex h-7 min-w-[28px] items-center justify-center rounded-full px-1.5 font-mono text-[11px] tabular-nums ${outcomeCircleClass(ball)}`}
                    >
                      {formatBallLabel(ball)}
                    </span>
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                      <span className="font-semibold text-slate-900">{ball.bowler}</span>
                      <span>to</span>
                      <span className="font-medium text-slate-800">{ball.batter}</span>
                      {eventTag && (
                        <span
                          className={`font-mono text-[11px] font-bold tracking-wide ${
                            ball.wicket
                              ? 'text-rose-700'
                              : ball.batRuns === 6
                                ? 'text-purple-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          · {eventTag}
                        </span>
                      )}
                      {ball.commentarySource === 'gemini' && (
                        <span className="text-[11px] font-medium text-emerald-700">· AI</span>
                      )}
                    </div>
                    <p className="mt-1 text-sm leading-relaxed text-slate-800">
                      {ball.commentary || 'Delivery recorded — generating commentary...'}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
