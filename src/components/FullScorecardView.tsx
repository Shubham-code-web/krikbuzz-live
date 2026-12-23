import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import type { InningsScorecard, Scorecard } from '../shared/types.ts';

interface FullScorecardViewProps {
  scorecard: Scorecard;
}

function InningsAccordion({
  innings,
  defaultOpen,
}: {
  innings: InningsScorecard;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
      <button
        id={`innings-header-${innings.innings}`}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={`innings-panel-${innings.innings}`}
        className="flex w-full items-center justify-between gap-4 bg-[#0e2d26] px-5 py-3.5 text-left text-white transition hover:bg-[#11372f]"
      >
        <div className="flex items-center gap-3 min-w-0">
          <h3 className="truncate font-display text-xl font-bold tracking-wide">
            {innings.battingTeam} Innings
          </h3>
          <span className="text-xs text-emerald-200/80 whitespace-nowrap">
            {innings.complete ? 'Final' : 'Batting'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-3">
          <span className="font-mono text-sm font-bold tabular-nums sm:text-base">
            {innings.runs}/{innings.wickets}{' '}
            <span className="text-xs font-normal text-emerald-100/80">({innings.overs} Ov)</span>
          </span>
          {open ? (
            <ChevronUp className="h-4 w-4 text-emerald-200" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-4 w-4 text-emerald-200" aria-hidden="true" />
          )}
        </div>
      </button>

      {open && (
        <div
          id={`innings-panel-${innings.innings}`}
          role="region"
          aria-labelledby={`innings-header-${innings.innings}`}
        >
          {/* Batting Table */}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[500px] text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="px-5 py-2.5">Batter</th>
                  <th className="px-3 py-2.5">Dismissal</th>
                  <th className="px-3 py-2.5 text-right">R</th>
                  <th className="px-3 py-2.5 text-right">B</th>
                  <th className="px-3 py-2.5 text-right">4s</th>
                  <th className="px-3 py-2.5 text-right">6s</th>
                  <th className="px-5 py-2.5 text-right">SR</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {innings.batters.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-5 py-6 text-center text-xs text-slate-500">
                      No batters recorded yet.
                    </td>
                  </tr>
                ) : (
                  innings.batters.map((b) => (
                    <tr key={b.name} className={b.atCrease && !b.out ? 'bg-emerald-50/45' : ''}>
                      <td className="px-5 py-3 font-semibold text-slate-900 whitespace-nowrap">
                        {b.name}
                        {b.onStrike && <span className="ml-0.5 text-emerald-700">*</span>}
                      </td>
                      <td className="px-3 py-3 text-xs text-slate-500">
                        {b.out ? b.dismissal || 'out' : b.atCrease ? 'batting' : 'not out'}
                      </td>
                      <td className="px-3 py-3 text-right font-mono font-bold text-slate-900 tabular-nums">{b.runs}</td>
                      <td className="px-3 py-3 text-right font-mono text-slate-600 tabular-nums">{b.balls}</td>
                      <td className="px-3 py-3 text-right font-mono text-slate-600 tabular-nums">{b.fours}</td>
                      <td className="px-3 py-3 text-right font-mono text-slate-600 tabular-nums">{b.sixes}</td>
                      <td className="px-5 py-3 text-right font-mono text-slate-600 tabular-nums">{b.strikeRate.toFixed(1)}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Extras & Total */}
          <div className="divide-y divide-slate-200 border-t border-slate-200 bg-slate-50/75 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-slate-600">
              <span className="font-medium">Extras</span>
              <span className="font-mono tabular-nums">
                <strong className="text-slate-900">{innings.extras.total}</strong>{' '}
                (w {innings.extras.wides}, nb {innings.extras.noBalls}, b {innings.extras.byes}, lb {innings.extras.legByes})
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm font-semibold text-slate-900">
              <span>Total</span>
              <span className="font-mono tabular-nums">
                {innings.runs}/{innings.wickets}{' '}
                <span className="text-xs font-normal text-slate-500">
                  ({innings.overs} Ov, RR {innings.runRate.toFixed(2)})
                </span>
              </span>
            </div>
          </div>

          {/* Fall of Wickets */}
          {innings.fallOfWickets.length > 0 && (
            <div className="border-t border-slate-200 px-5 py-3.5">
              <h4 className="text-xs font-semibold text-slate-700">Fall of Wickets</h4>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-slate-600">
                {innings.fallOfWickets.map((fow) => (
                  <span key={fow.wicketNumber} className="tabular-nums">
                    <strong className="font-mono text-slate-900">
                      {fow.runs}-{fow.wicketNumber}
                    </strong>{' '}
                    ({fow.batter}, {fow.overs})
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Bowling Figures */}
          <div className="border-t border-slate-200">
            <div className="bg-slate-50 px-5 py-2.5 text-xs font-semibold text-slate-700">
              {innings.bowlingTeam} Bowling
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[440px] text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-100 text-xs font-medium text-slate-500">
                    <th className="px-5 py-2.5">Bowler</th>
                    <th className="px-3 py-2.5 text-right">O</th>
                    <th className="px-3 py-2.5 text-right">M</th>
                    <th className="px-3 py-2.5 text-right">R</th>
                    <th className="px-3 py-2.5 text-right">W</th>
                    <th className="px-5 py-2.5 text-right">ECON</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {innings.bowlers.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-5 py-6 text-center text-xs text-slate-500">
                        No overs bowled yet.
                      </td>
                    </tr>
                  ) : (
                    innings.bowlers.map((bw) => (
                      <tr key={bw.name} className={bw.isCurrent ? 'bg-emerald-50/40' : ''}>
                        <td className="px-5 py-3 font-medium text-slate-900">
                          {bw.name}
                          {bw.isCurrent && <span className="ml-0.5 text-emerald-700">*</span>}
                        </td>
                        <td className="px-3 py-3 text-right font-mono text-slate-600 tabular-nums">{bw.overs}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-600 tabular-nums">{bw.maidens}</td>
                        <td className="px-3 py-3 text-right font-mono text-slate-600 tabular-nums">{bw.runs}</td>
                        <td className="px-3 py-3 text-right font-mono font-bold text-slate-900 tabular-nums">{bw.wickets}</td>
                        <td className="px-5 py-3 text-right font-mono text-slate-600 tabular-nums">{bw.economy.toFixed(2)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function FullScorecardView({ scorecard }: FullScorecardViewProps) {
  return (
    <div className="space-y-4">
      {[...scorecard.innings]
        .sort((a, b) => b.innings - a.innings)
        .map((inn) => (
          <InningsAccordion
            key={inn.innings}
            innings={inn}
            defaultOpen={inn.innings === scorecard.currentInnings || scorecard.innings.length === 1}
          />
        ))}
    </div>
  );
}
