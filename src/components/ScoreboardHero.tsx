import { Bell, BellOff, Download, WifiOff } from 'lucide-react';
import type { InningsScorecard, Match, Scorecard, WinProbability } from '../shared/types.ts';
import type { ConnectionState } from '../hooks/useMatchSocket.ts';
import { TeamCrest } from './TeamCrest.tsx';

interface ScoreboardHeroProps {
  match: Match;
  scorecard: Scorecard;
  selectedInnings: number;
  onSelectInnings: (inn: number) => void;
  connectionStatus: ConnectionState;
  viewers: number;
  isOnline: boolean;
  alertsEnabled: boolean;
  onToggleAlerts: () => void;
  canInstall: boolean;
  isIOS: boolean;
  onInstall: () => void;
  winProbability?: WinProbability | null;
}

const HERO_IMG_URL = '/src/assets/images/stadium_floodlights_hero_1797840295018.jpg';

export function ScoreboardHero({
  match,
  scorecard,
  selectedInnings,
  onSelectInnings,
  connectionStatus,
  viewers,
  isOnline,
  alertsEnabled,
  onToggleAlerts,
  canInstall,
  isIOS,
  onInstall,
  winProbability,
}: ScoreboardHeroProps) {
  const displayedInnings: InningsScorecard =
    scorecard.innings.find((i) => i.innings === selectedInnings) ?? scorecard.innings[0];
  const otherInnings = scorecard.innings.find((i) => i.innings !== displayedInnings.innings) ?? null;

  const isLive = scorecard.status === 'live';
  const showActiveChase =
    scorecard.currentInnings === 2 &&
    scorecard.runsNeeded !== null &&
    scorecard.ballsRemaining !== null &&
    !scorecard.resultText;

  const teamColor = (code: string) =>
    code === match.teamA.code ? match.teamA.color : match.teamB.color;

  return (
    <section
      aria-label="Live match scoreboard"
      className="relative overflow-hidden rounded-2xl bg-[#0a231e] text-white shadow-lg"
    >
      {/* Stadium Floodlight Backdrop with Measured Scrim */}
      <img
        src={HERO_IMG_URL}
        alt={`${match.venue} illuminated under twilight floodlights`}
        referrerPolicy="no-referrer"
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center opacity-28"
        onError={(e) => {
          (e.currentTarget as HTMLImageElement).style.display = 'none';
        }}
      />
      <div
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-[#07261f]/96 via-[#0a231e]/90 to-[#0f342d]/82"
        aria-hidden="true"
      />

      <div className="relative z-10 p-5 sm:p-6">
        {/* Top Metadata Row */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-100/80">
            <span className="inline-flex items-center gap-1.5 font-semibold text-white">
              {isLive && (
                <span
                  className={`h-2 w-2 rounded-full ${
                    connectionStatus === 'live' ? 'bg-rose-500 animate-pulse' : 'bg-amber-400'
                  }`}
                  aria-hidden="true"
                />
              )}
              {isLive
                ? connectionStatus === 'live'
                  ? 'LIVE'
                  : connectionStatus === 'reconnecting'
                    ? 'Reconnecting'
                    : 'Cached'
                : 'RESULT'}
            </span>
            <span aria-hidden="true" className="text-emerald-200/40">·</span>
            <span>{match.format}</span>
            <span aria-hidden="true" className="text-emerald-200/40">·</span>
            <span className="truncate max-w-[200px] sm:max-w-none">
              {match.venue}, {match.city}
            </span>
            {viewers > 0 && (
              <>
                <span aria-hidden="true" className="text-emerald-200/40">·</span>
                <span className="font-mono tabular-nums text-emerald-100/90">
                  {viewers} watching
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-2">
            {!isOnline && (
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300">
                <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
                Offline
              </span>
            )}
            <button
              type="button"
              onClick={onToggleAlerts}
              aria-pressed={alertsEnabled}
              aria-label={alertsEnabled ? 'Mute wicket alerts' : 'Enable wicket alerts'}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-white/10 px-3 text-xs font-medium text-white transition hover:bg-white/20 whitespace-nowrap shrink-0"
              title={alertsEnabled ? 'Mute wicket alerts' : 'Enable wicket push notifications'}
            >
              {alertsEnabled ? (
                <Bell className="h-3.5 w-3.5 text-amber-300" aria-hidden="true" />
              ) : (
                <BellOff className="h-3.5 w-3.5 text-emerald-100/80" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">{alertsEnabled ? 'Alerts on' : 'Wicket alerts'}</span>
            </button>
            {(canInstall || isIOS) && (
              <button
                type="button"
                onClick={onInstall}
                aria-label="Install Krikbuzz Live app"
                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg bg-emerald-500 px-3 text-xs font-semibold text-slate-950 transition hover:bg-emerald-400 whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Install</span>
              </button>
            )}
          </div>
        </div>

        {/* Score Banner & Situation */}
        <div className="mt-4 flex flex-col gap-5 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <p className="text-sm font-medium text-emerald-100/85">{match.title}</p>

            <div
              aria-live="polite"
              aria-atomic="true"
              className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2"
            >
              <div className="flex items-center gap-3">
                <TeamCrest
                  code={displayedInnings.battingCode}
                  color={teamColor(displayedInnings.battingCode)}
                  size="lg"
                />
                <span className="font-display text-2xl font-bold tracking-wide text-emerald-50 sm:text-3xl">
                  {displayedInnings.battingCode}
                </span>
                <span className="font-display text-5xl font-extrabold leading-none tracking-tight text-white tabular-nums sm:text-6xl">
                  {displayedInnings.runs}/{displayedInnings.wickets}
                </span>
              </div>
              <span className="font-mono text-base font-medium text-emerald-100/85 tabular-nums sm:text-lg">
                ({displayedInnings.overs} / {match.totalOvers} Ov)
              </span>
            </div>

            {otherInnings && (
              <div className="mt-2 flex items-center gap-2 text-xs text-emerald-100/75">
                <TeamCrest
                  code={otherInnings.battingCode}
                  color={teamColor(otherInnings.battingCode)}
                  size="sm"
                />
                <span>
                  {otherInnings.battingCode}{' '}
                  <strong className="font-mono text-emerald-50 tabular-nums">
                    {otherInnings.runs}/{otherInnings.wickets}
                  </strong>{' '}
                  ({otherInnings.overs} Ov)
                </span>
              </div>
            )}

            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-emerald-100/80">
              <span>
                CRR <strong className="font-mono text-white tabular-nums">{displayedInnings.runRate.toFixed(2)}</strong>
              </span>
              {scorecard.target !== null && (
                <>
                  <span aria-hidden="true" className="text-emerald-200/35">·</span>
                  <span>
                    Target <strong className="font-mono text-white tabular-nums">{scorecard.target}</strong>
                  </span>
                </>
              )}
              {showActiveChase && scorecard.requiredRunRate !== null && (
                <>
                  <span aria-hidden="true" className="text-emerald-200/35">·</span>
                  <span>
                    RRR <strong className="font-mono text-amber-300 tabular-nums">{scorecard.requiredRunRate.toFixed(2)}</strong>
                  </span>
                </>
              )}
              <span aria-hidden="true" className="text-emerald-200/35">·</span>
              <span>
                Extras <strong className="font-mono text-white tabular-nums">{displayedInnings.extras.total}</strong>
              </span>
            </div>

            {scorecard.resultText ? (
              <p className="mt-2.5 text-sm font-semibold text-amber-300">{scorecard.resultText}</p>
            ) : showActiveChase ? (
              <p className="mt-2.5 text-sm font-semibold text-emerald-300">
                {displayedInnings.battingTeam} need {scorecard.runsNeeded} run{scorecard.runsNeeded === 1 ? '' : 's'} in {scorecard.ballsRemaining} ball{scorecard.ballsRemaining === 1 ? '' : 's'}
              </p>
            ) : (
              <p className="mt-2.5 text-xs text-emerald-100/70">{match.toss}</p>
            )}
          </div>

          {/* Right side: Innings Switcher & Active Over summary */}
          <div className="flex flex-col items-start gap-3 lg:items-end">
            {scorecard.innings.length > 1 && (
              <div
                role="group"
                aria-label="Select innings"
                className="flex items-center gap-1 rounded-lg bg-white/10 p-1"
              >
                {scorecard.innings.map((inn) => (
                  <button
                    key={inn.innings}
                    type="button"
                    aria-pressed={selectedInnings === inn.innings}
                    aria-label={`${inn.battingCode} ${inn.runs}/${inn.wickets}, ${inn.battingTeam} innings ${inn.innings}`}
                    onClick={() => onSelectInnings(inn.innings)}
                    className={`whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                      selectedInnings === inn.innings
                        ? 'bg-white text-slate-900'
                        : 'text-emerald-50 hover:bg-white/10'
                    }`}
                  >
                    {inn.battingCode} {inn.runs}/{inn.wickets}
                  </button>
                ))}
              </div>
            )}
            <p className="text-xs text-emerald-100/75">
              This over:{' '}
              <strong className="font-mono text-white tabular-nums">
                {scorecard.activeOver.runsInOver} runs
              </strong>{' '}
              · {scorecard.activeOver.legalBallsInOver}/6 legal balls
            </p>
          </div>
        </div>

        {/* Visual Win Probability Horizontal Split Bar */}
        {winProbability && (
          <div className="mt-5 border-t border-white/10 pt-4" aria-label="Win probability">
            <div className="mb-1.5 flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-semibold text-white">
                <TeamCrest code={winProbability.teamACode} color={match.teamA.color} size="sm" />
                <span>{winProbability.teamACode}</span>
                <span className="font-mono text-emerald-300 tabular-nums">{winProbability.teamA}%</span>
              </span>
              <span className="text-[11px] text-emerald-100/70">
                Win probability · {winProbability.source === 'gemini' ? 'AI model' : 'Live model'}
              </span>
              <span className="flex items-center gap-1.5 font-semibold text-white">
                <span className="font-mono text-amber-300 tabular-nums">{winProbability.teamB}%</span>
                <span>{winProbability.teamBCode}</span>
                <TeamCrest code={winProbability.teamBCode} color={match.teamB.color} size="sm" />
              </span>
            </div>
            <div
              className="flex h-2.5 w-full overflow-hidden rounded-full bg-white/10"
              role="progressbar"
              aria-valuenow={winProbability.teamA}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-label={`${winProbability.teamACode} ${winProbability.teamA}%, ${winProbability.teamBCode} ${winProbability.teamB}%`}
            >
              <div
                className="h-full bg-emerald-400 transition-all duration-700 ease-out"
                style={{ width: `${winProbability.teamA}%` }}
              />
              <div
                className="h-full bg-amber-400 transition-all duration-700 ease-out"
                style={{ width: `${winProbability.teamB}%` }}
              />
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
