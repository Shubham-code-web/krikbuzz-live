import { useMemo } from 'react';
import type { InningsScorecard, Match, Scorecard } from '../shared/types.ts';

interface OversGraphsViewProps {
  match: Match;
  scorecard: Scorecard;
  selectedInnings: number;
  onSelectInnings: (inn: number) => void;
}

function buildCumulativeRunRate(inn: InningsScorecard): Array<{ over: number; runRate: number; runs: number }> {
  let totalRuns = 0;
  let totalLegal = 0;
  return inn.overSummaries.map((ov) => {
    totalRuns += ov.runs;
    totalLegal += ov.legalBalls;
    const rr = totalLegal > 0 ? Number(((totalRuns / totalLegal) * 6).toFixed(2)) : 0;
    return { over: ov.over, runRate: rr, runs: totalRuns };
  });
}

function miniBallClass(ball: { label: string; wicket: boolean; extra: string; runs: number }): string {
  if (ball.wicket) return 'bg-rose-600 text-white';
  if (ball.label === '6') return 'bg-purple-600 text-white';
  if (ball.label === '4') return 'bg-emerald-600 text-white';
  if (ball.extra !== 'none') return 'bg-sky-100 text-sky-900';
  if (ball.runs === 0) return 'bg-slate-100 text-slate-500';
  return 'bg-slate-800 text-white';
}

export function OversGraphsView({
  match,
  scorecard,
  selectedInnings,
  onSelectInnings,
}: OversGraphsViewProps) {
  const activeInn =
    scorecard.innings.find((i) => i.innings === selectedInnings) ?? scorecard.innings[0];

  const manhattanMax = useMemo(() => {
    const peak = Math.max(12, ...activeInn.overSummaries.map((o) => o.runs));
    return Math.ceil(peak / 4) * 4;
  }, [activeInn.overSummaries]);

  const inn1Series = useMemo(() => {
    const inn1 = scorecard.innings.find((i) => i.innings === 1);
    return inn1 ? buildCumulativeRunRate(inn1) : [];
  }, [scorecard.innings]);

  const inn2Series = useMemo(() => {
    const inn2 = scorecard.innings.find((i) => i.innings === 2);
    return inn2 ? buildCumulativeRunRate(inn2) : [];
  }, [scorecard.innings]);

  const maxOverCount = Math.max(
    match.totalOvers > 0 ? Math.min(match.totalOvers, Math.max(6, activeInn.overSummaries.length)) : 6,
    inn1Series.length,
    inn2Series.length,
    4
  );

  const maxRR = useMemo(() => {
    const vals = [
      ...inn1Series.map((p) => p.runRate),
      ...inn2Series.map((p) => p.runRate),
      scorecard.requiredRunRate ?? 0,
      10,
    ];
    return Math.ceil(Math.max(...vals) / 2) * 2;
  }, [inn1Series, inn2Series, scorecard.requiredRunRate]);

  // SVG dimensions for Run Rate line chart
  const chartW = 640;
  const chartH = 220;
  const padL = 40;
  const padR = 16;
  const padT = 18;
  const padB = 30;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const toX = (over: number) =>
    maxOverCount <= 1 ? padL + plotW / 2 : padL + ((over - 1) / (maxOverCount - 1)) * plotW;
  const toY = (rr: number) => padT + plotH - Math.min(1, Math.max(0, rr / maxRR)) * plotH;

  const makePath = (series: Array<{ over: number; runRate: number }>) =>
    series.map((pt, i) => `${i === 0 ? 'M' : 'L'} ${toX(pt.over).toFixed(1)} ${toY(pt.runRate).toFixed(1)}`).join(' ');

  return (
    <div className="space-y-4">
      {/* Innings Selector */}
      {scorecard.innings.length > 1 && (
        <div
          role="group"
          aria-label="Select innings for charts"
          className="flex items-center gap-1 rounded-lg bg-slate-200/80 p-1 w-fit"
        >
          {scorecard.innings.map((inn) => (
            <button
              key={inn.innings}
              type="button"
              aria-pressed={selectedInnings === inn.innings}
              aria-label={`${inn.battingCode} ${inn.runs}/${inn.wickets}, ${inn.battingTeam} innings ${inn.innings}`}
              onClick={() => onSelectInnings(inn.innings)}
              className={`whitespace-nowrap rounded-md px-3.5 py-1.5 text-xs font-semibold transition ${
                selectedInnings === inn.innings
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {inn.battingCode} {inn.runs}/{inn.wickets}
            </button>
          ))}
        </div>
      )}

      {/* Manhattan Bar Chart */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs" aria-label="Manhattan runs per over chart">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="font-display text-xl font-bold text-slate-900">Manhattan Chart</h3>
            <p className="text-xs text-slate-500">
              {activeInn.battingTeam} runs per over · Red dots mark wickets fallen
            </p>
          </div>
          <span className="font-mono text-xs text-slate-600 tabular-nums">
            {activeInn.runs}/{activeInn.wickets} ({activeInn.overs} ov)
          </span>
        </div>

        {activeInn.overSummaries.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-500">
            Waiting for the first over to begin.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto pb-1">
            <svg
              viewBox={`0 0 ${Math.max(480, activeInn.overSummaries.length * 38 + 56)} 225`}
              className="h-[225px] w-full min-w-[440px]"
              role="img"
              aria-label={`Runs per over bar chart for ${activeInn.battingTeam}`}
            >
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const val = Math.round(manhattanMax * frac);
                const y = 26 + (1 - frac) * 158;
                return (
                  <g key={frac}>
                    <line x1="36" x2="100%" y1={y} y2={y} stroke="#e2e8f0" strokeWidth="1" strokeDasharray={frac === 0 ? undefined : '3 3'} />
                    <text x="30" y={y + 4} textAnchor="end" className="fill-slate-400 font-mono text-[10px]">
                      {val}
                    </text>
                  </g>
                );
              })}

              {activeInn.overSummaries.map((ov, idx) => {
                const step = Math.max(30, Math.min(54, 480 / Math.max(activeInn.overSummaries.length, 6)));
                const barW = Math.max(14, step - 12);
                const x = 44 + idx * step;
                const barH = Math.max(3, (ov.runs / manhattanMax) * 158);
                const y = 184 - barH;
                const barColor = activeInn.innings === 1 ? '#047857' : '#d97706';

                return (
                  <g key={ov.over}>
                    <rect
                      x={x}
                      y={y}
                      width={barW}
                      height={barH}
                      rx="4"
                      fill={barColor}
                      opacity={ov.complete ? 0.92 : 0.6}
                    >
                      <title>Over {ov.over}: {ov.runs} runs, {ov.wickets} wicket(s)</title>
                    </rect>
                    <text
                      x={x + barW / 2}
                      y={y - 5}
                      textAnchor="middle"
                      className="fill-slate-700 font-mono text-[10px] font-semibold"
                    >
                      {ov.runs}
                    </text>
                    {ov.wickets > 0 &&
                      Array.from({ length: Math.min(ov.wickets, 3) }).map((_, wi) => (
                        <circle
                          key={wi}
                          cx={x + barW / 2}
                          cy={Math.max(10, y - 16 - wi * 9)}
                          r="4"
                          fill="#dc2626"
                          stroke="#fff"
                          strokeWidth="1.2"
                        />
                      ))}
                    <text
                      x={x + barW / 2}
                      y="202"
                      textAnchor="middle"
                      className="fill-slate-500 font-mono text-[10px]"
                    >
                      {ov.over}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        )}
      </section>

      {/* Run Rate Progression Line Comparison */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs" aria-label="Run rate progression chart">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-xl font-bold text-slate-900">Run Rate Progression</h3>
            <p className="text-xs text-slate-500">Cumulative runs per over across innings</p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-700" aria-hidden="true" />
              {match.teamA.code} (Inn 1)
            </span>
            {inn2Series.length > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-amber-600" aria-hidden="true" />
                {match.teamB.code} (Inn 2)
              </span>
            )}
            {scorecard.requiredRunRate !== null && !scorecard.resultText && (
              <span className="inline-flex items-center gap-1.5">
                <span className="h-0.5 w-3 bg-rose-500" aria-hidden="true" />
                RRR {scorecard.requiredRunRate.toFixed(1)}
              </span>
            )}
          </div>
        </div>

        {inn1Series.length === 0 ? (
          <p className="py-10 text-center text-xs text-slate-500">Run rate data appears once the first over starts.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <svg viewBox={`0 0 ${chartW} ${chartH}`} className="h-[220px] w-full min-w-[440px]" role="img" aria-label="Run rate comparison line chart">
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const val = Number((maxRR * frac).toFixed(0));
                const y = padT + (1 - frac) * plotH;
                return (
                  <g key={frac}>
                    <line x1={padL} x2={chartW - padR} y1={y} y2={y} stroke="#e2e8f0" strokeWidth="1" strokeDasharray={frac === 0 ? undefined : '3 3'} />
                    <text x={padL - 8} y={y + 4} textAnchor="end" className="fill-slate-400 font-mono text-[10px]">
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* X-axis labels */}
              {Array.from({ length: maxOverCount }, (_, i) => i + 1)
                .filter((ov) => maxOverCount <= 12 || ov === 1 || ov % 2 === 0 || ov === maxOverCount)
                .map((ov) => (
                  <text key={ov} x={toX(ov)} y={chartH - 8} textAnchor="middle" className="fill-slate-500 font-mono text-[10px]">
                    Ov {ov}
                  </text>
                ))}

              {/* Required Run Rate dashed line */}
              {scorecard.requiredRunRate !== null && !scorecard.resultText && (
                <line
                  x1={padL}
                  x2={chartW - padR}
                  y1={toY(scorecard.requiredRunRate)}
                  y2={toY(scorecard.requiredRunRate)}
                  stroke="#e11d48"
                  strokeWidth="1.5"
                  strokeDasharray="5 4"
                />
              )}

              {/* Innings 1 line */}
              <path d={makePath(inn1Series)} fill="none" stroke="#047857" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              {inn1Series.map((pt) => (
                <circle key={`i1_${pt.over}`} cx={toX(pt.over)} cy={toY(pt.runRate)} r="3.2" fill="#047857" stroke="#fff" strokeWidth="1.2">
                  <title>{match.teamA.code} Over {pt.over}: {pt.runRate.toFixed(2)} rpo ({pt.runs} runs)</title>
                </circle>
              ))}

              {/* Innings 2 line */}
              {inn2Series.length > 0 && (
                <>
                  <path d={makePath(inn2Series)} fill="none" stroke="#d97706" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
                  {inn2Series.map((pt) => (
                    <circle key={`i2_${pt.over}`} cx={toX(pt.over)} cy={toY(pt.runRate)} r="3.2" fill="#d97706" stroke="#fff" strokeWidth="1.2">
                      <title>{match.teamB.code} Over {pt.over}: {pt.runRate.toFixed(2)} rpo ({pt.runs} runs)</title>
                    </circle>
                  ))}
                </>
              )}
            </svg>
          </div>
        )}
      </section>

      {/* Over-by-Over Ball Summary Table */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
        <div className="border-b border-slate-100 px-5 py-3.5">
          <h3 className="font-display text-lg font-bold text-slate-900">Over Breakdown</h3>
        </div>
        {activeInn.overSummaries.length === 0 ? (
          <p className="p-6 text-center text-xs text-slate-500">No overs recorded yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {[...activeInn.overSummaries].reverse().map((ov) => (
              <li key={ov.over} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="flex items-center gap-3">
                  <span className="w-12 font-mono text-xs font-semibold text-slate-900 tabular-nums">
                    Ov {ov.over}
                  </span>
                  <div
                    role="list"
                    aria-label={`Over ${ov.over} deliveries`}
                    className="flex flex-wrap items-center gap-1"
                  >
                    {ov.balls.map((b, bi) => {
                      const desc = b.wicket
                        ? 'wicket'
                        : b.extra !== 'none'
                          ? `${b.extra}, ${b.runs} run${b.runs === 1 ? '' : 's'}`
                          : b.runs === 0
                            ? 'dot ball, 0 runs'
                            : `${b.runs} run${b.runs === 1 ? '' : 's'}`;
                      return (
                        <span
                          key={`${ov.over}_${b.seq}_${bi}`}
                          role="listitem"
                          aria-label={`Over ${ov.over}, ball ${bi + 1}: ${desc}`}
                          className={`flex h-6 min-w-[24px] items-center justify-center rounded-full px-1 font-mono text-[10px] font-semibold tabular-nums ${miniBallClass(b)}`}
                        >
                          <span aria-hidden="true">{b.label}</span>
                        </span>
                      );
                    })}
                  </div>
                </div>
                <span className="font-mono text-xs text-slate-600 tabular-nums">
                  <strong className="text-slate-900">{ov.runs} runs</strong>
                  {ov.wickets > 0 ? <span className="text-rose-700 font-semibold"> · {ov.wickets} wkt</span> : null}
                  <span className="ml-1.5 text-slate-400">({ov.bucket})</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
