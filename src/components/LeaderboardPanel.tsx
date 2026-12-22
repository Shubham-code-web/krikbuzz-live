import type { LeaderboardEntry, User } from '../shared/types.ts';

interface LeaderboardPanelProps {
  entries: LeaderboardEntry[];
  currentUser: User | null;
}

export function LeaderboardPanel({ entries, currentUser }: LeaderboardPanelProps) {
  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs">
      <div className="border-b border-slate-100 px-5 py-3.5">
        <h3 className="font-display text-xl font-bold text-slate-900">Live Leaderboard</h3>
        <p className="text-xs text-slate-500">10 pts exact bucket · 3 pts adjacent bucket</p>
      </div>

      {entries.length === 0 ? (
        <div className="p-8 text-center">
          <p className="text-sm font-medium text-slate-700">No predictions scored yet</p>
          <p className="mt-1 text-xs text-slate-500">
            Lock a runs prediction for the next over to claim the top spot.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {entries.map((entry) => {
            const isMe = currentUser?.id === entry.userId;
            return (
              <li
                key={entry.userId}
                className={`flex items-center justify-between gap-3 px-5 py-3.5 ${
                  isMe ? 'bg-blue-50/60' : ''
                }`}
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <span className="w-6 font-mono text-sm font-bold text-slate-400 tabular-nums">
                    {entry.rank}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {entry.name}{isMe ? ' (You)' : ''}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {entry.exactHits} exact · {entry.adjacentHits} close · {entry.totalPredictions} picks
                    </p>
                  </div>
                </div>
                <span className="shrink-0 font-mono text-base font-bold text-slate-900 tabular-nums">
                  {entry.points} <span className="text-xs font-medium text-slate-500">pts</span>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
