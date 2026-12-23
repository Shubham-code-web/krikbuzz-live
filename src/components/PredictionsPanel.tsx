import { useState } from 'react';
import { Lock, CheckCircle2 } from 'lucide-react';
import { PREDICTION_BUCKETS } from '../shared/cricket.ts';
import type {
  Prediction,
  PredictionBucket,
  PredictionDistribution,
  Scorecard,
  User,
} from '../shared/types.ts';

interface PredictionsPanelProps {
  scorecard: Scorecard;
  predictions: Prediction[];
  distribution: PredictionDistribution | null;
  user: User | null;
  onRequestAuth: () => void;
  onSubmit: (innings: number, over: number, bucket: PredictionBucket) => Promise<void>;
}

const BUCKET_LABELS: Record<PredictionBucket, { title: string; hint: string }> = {
  '0-5': { title: '0–5 runs', hint: 'Tight over' },
  '6-10': { title: '6–10 runs', hint: 'Steady pace' },
  '11+': { title: '11+ runs', hint: 'Big over' },
};

export function PredictionsPanel({
  scorecard,
  predictions,
  distribution,
  user,
  onRequestAuth,
  onSubmit,
}: PredictionsPanelProps) {
  const [submitting, setSubmitting] = useState<PredictionBucket | null>(null);
  const [error, setError] = useState<string | null>(null);

  const target = scorecard.nextOpenOver;
  const existingForTarget = predictions.find(
    (p) => p.innings === target.innings && p.over === target.over
  );

  const handlePick = async (bucket: PredictionBucket) => {
    if (!user) {
      onRequestAuth();
      return;
    }
    setError(null);
    setSubmitting(bucket);
    try {
      await onSubmit(target.innings, target.over, bucket);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save prediction.');
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="font-display text-xl font-bold text-slate-900">
              {target.available
                ? `Predict Over ${target.over}`
                : 'Predictions Closed'}
            </h3>
            <p className="mt-0.5 text-xs text-slate-500">
              {target.available
                ? `Innings ${target.innings} · Locks before the first ball · 10 pts exact, 3 pts adjacent`
                : 'This match has concluded.'}
            </p>
          </div>
          {!target.available && (
            <Lock className="h-4 w-4 text-slate-400 shrink-0 mt-1" aria-hidden="true" />
          )}
        </div>

        {target.available && (
          <div className="mt-4">
            {existingForTarget ? (
              <div className="flex items-center gap-2.5 rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-900">
                <CheckCircle2 className="h-4 w-4 text-emerald-700 shrink-0" aria-hidden="true" />
                <span>
                  Locked in <strong>{existingForTarget.bucket} runs</strong> for Innings {target.innings}, Over {target.over}.
                </span>
              </div>
            ) : (
              <div
                role="group"
                aria-label={`Predict runs bucket for Innings ${target.innings}, Over ${target.over}`}
                className="grid grid-cols-3 gap-2.5"
              >
                {PREDICTION_BUCKETS.map((bucket) => {
                  const pct =
                    distribution &&
                    distribution.innings === target.innings &&
                    distribution.over === target.over &&
                    distribution.total > 0
                      ? Math.round((distribution.counts[bucket] / distribution.total) * 100)
                      : null;
                  const isPressed = submitting === bucket;

                  return (
                    <button
                      key={bucket}
                      type="button"
                      disabled={submitting !== null}
                      aria-pressed={isPressed}
                      aria-label={`Predict ${BUCKET_LABELS[bucket].title} (${BUCKET_LABELS[bucket].hint}) for Over ${target.over}${pct !== null ? `, ${pct}% picked` : ''}`}
                      onClick={() => handlePick(bucket)}
                      className="flex min-h-[76px] flex-col items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-2 py-3 text-center transition hover:border-blue-600 hover:bg-blue-50 active:scale-[0.98] disabled:opacity-60"
                    >
                      <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
                        {BUCKET_LABELS[bucket].title}
                      </span>
                      <span className="mt-0.5 text-[11px] text-slate-500">
                        {submitting === bucket ? 'Saving...' : BUCKET_LABELS[bucket].hint}
                      </span>
                      {pct !== null && (
                        <span className="mt-1 font-mono text-[10px] font-medium text-blue-700 tabular-nums">
                          {pct}% picked
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {!user && (
              <p className="mt-3 text-xs text-slate-500">
                <button
                  type="button"
                  onClick={onRequestAuth}
                  className="font-semibold text-blue-700 underline underline-offset-2 hover:text-blue-800"
                >
                  Sign in
                </button>{' '}
                to lock your pick and earn leaderboard points.
              </p>
            )}

            {error && (
              <div role="alert" className="mt-3 rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
                {error}
              </div>
            )}
          </div>
        )}

        {/* Crowd distribution bar for next open over */}
        {distribution && distribution.total > 0 && distribution.over === target.over && (
          <div className="mt-4 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>Crowd picks for Over {target.over}</span>
              <span className="font-mono tabular-nums">{distribution.total} votes</span>
            </div>
            <div
              role="group"
              aria-label={`Crowd picks distribution for Over ${target.over}: 0 to 5 runs ${distribution.counts['0-5']}, 6 to 10 runs ${distribution.counts['6-10']}, 11 plus runs ${distribution.counts['11+']}`}
              className="mt-2 flex h-2 overflow-hidden rounded-full bg-slate-100"
            >
              <div
                aria-hidden="true"
                className="bg-slate-600 transition-all"
                style={{ width: `${(distribution.counts['0-5'] / distribution.total) * 100}%` }}
              />
              <div
                aria-hidden="true"
                className="bg-blue-600 transition-all"
                style={{ width: `${(distribution.counts['6-10'] / distribution.total) * 100}%` }}
              />
              <div
                aria-hidden="true"
                className="bg-amber-500 transition-all"
                style={{ width: `${(distribution.counts['11+'] / distribution.total) * 100}%` }}
              />
            </div>
            <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-slate-500 tabular-nums">
              <span>0-5: {distribution.counts['0-5']}</span>
              <span>6-10: {distribution.counts['6-10']}</span>
              <span>11+: {distribution.counts['11+']}</span>
            </div>
          </div>
        )}
      </div>

      {/* User's prediction history */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-2xs">
        <div className="border-b border-slate-100 px-5 py-3.5">
          <h3 className="font-display text-lg font-bold text-slate-900">Your Predictions</h3>
        </div>
        {!user ? (
          <div className="p-6 text-center text-xs text-slate-500">
            Sign in to track your over-by-over picks and points.
          </div>
        ) : predictions.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No predictions yet. Pick a runs bucket above before the next over starts.
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {predictions.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm">
                <div>
                  <span className="font-medium text-slate-900">
                    Inn {p.innings} · Over {p.over}
                  </span>
                  <p className="text-xs text-slate-500">
                    Picked <strong className="font-mono text-slate-700">{p.bucket}</strong>
                    {p.scored && p.actualRuns !== null && (
                      <> · Actual <strong className="font-mono text-slate-700">{p.actualRuns} ({p.actualBucket})</strong></>
                    )}
                  </p>
                </div>
                <span
                  className={`font-mono text-xs font-semibold tabular-nums ${
                    !p.scored
                      ? 'text-slate-400'
                      : p.points === 10
                        ? 'text-emerald-700'
                        : p.points === 3
                          ? 'text-amber-700'
                          : 'text-slate-500'
                  }`}
                >
                  {!p.scored ? 'Pending' : `+${p.points} pts`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
