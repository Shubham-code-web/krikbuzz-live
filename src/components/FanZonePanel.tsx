import { useEffect, useRef, useState } from 'react';
import { BarChart2, Check, Send } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import type { ChatMessage, Match, MatchPollState, PollOption, User } from '../shared/types.ts';

interface FanZonePanelProps {
  match: Match;
  poll: MatchPollState | null;
  messages: ChatMessage[];
  user: User | null;
  chatError: string | null;
  onClearChatError: () => void;
  onVoteWs: (option: PollOption) => boolean;
  onPollUpdated: (poll: MatchPollState) => void;
  onSendWsChat: (text: string, userName?: string) => boolean;
  onMessageAccepted: (msg: ChatMessage) => void;
}

export function FanZonePanel({
  match,
  poll,
  messages,
  user,
  chatError,
  onClearChatError,
  onVoteWs,
  onPollUpdated,
  onSendWsChat,
  onMessageAccepted,
}: FanZonePanelProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [votedOption, setVotedOption] = useState<PollOption | null>(null);
  const [voting, setVoting] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setVotedOption(null);
  }, [match.id]);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages.length]);

  const activeError = localError || chatError;

  const handleVote = async (option: PollOption) => {
    if (voting) return;
    setVoting(true);
    setVotedOption(option);
    const sentViaWs = onVoteWs(option);
    if (!sentViaWs) {
      try {
        const res = await api.votePoll(match.id, option);
        onPollUpdated(res.poll);
      } catch {
        setLocalError('Could not record your vote right now.');
      }
    }
    setTimeout(() => setVoting(false), 750);
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = text.trim();
    if (!clean) {
      setLocalError('Please enter a message before sending.');
      return;
    }
    if (clean.length > 400) {
      setLocalError('Message must be 400 characters or fewer.');
      return;
    }
    if (sending) return;

    setLocalError(null);
    onClearChatError();

    // Send live via WebSocket when connected so both signed-in and guest fans can chat immediately
    if (onSendWsChat(clean, user?.name)) {
      setText('');
      return;
    }

    // REST fallback when socket is temporarily reconnecting
    if (!user) {
      setLocalError('Reconnecting to live chat. Please try again in a moment.');
      return;
    }
    setSending(true);
    try {
      const res = await api.sendChat(match.id, clean);
      setText('');
      onMessageAccepted(res.message);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          setLocalError(`Blocked by moderation: ${err.message}`);
        } else {
          setLocalError(err.message);
        }
      } else {
        setLocalError('Failed to send message.');
      }
    } finally {
      setSending(false);
    }
  };

  const pollOptions: Array<{ key: PollOption; label: string; barClass: string }> = [
    { key: 'teamA', label: match.teamA.name, barClass: 'bg-sky-500/20' },
    { key: 'teamB', label: match.teamB.name, barClass: 'bg-amber-500/20' },
    { key: 'tie', label: 'Tie / No Result', barClass: 'bg-slate-400/20' },
  ];

  const totalVotes = poll?.total ?? 0;

  return (
    <div className="space-y-4">
      {/* Live Match Poll */}
      <section
        aria-label="Live match poll"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-2xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <BarChart2 className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h3 className="font-display text-lg font-bold text-slate-900">
              {poll?.question || 'Who will win?'}
            </h3>
          </div>
          <span className="font-mono text-xs text-slate-500 tabular-nums">
            {totalVotes} {totalVotes === 1 ? 'vote' : 'votes'}
          </span>
        </div>

        <div className="mt-3 space-y-2">
          {pollOptions.map(({ key, label, barClass }) => {
            const count = poll?.options[key] ?? 0;
            const pct = poll?.percentages[key] ?? 0;
            const isSelected = votedOption === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => void handleVote(key)}
                disabled={voting}
                aria-pressed={isSelected}
                className={`relative flex min-h-[44px] w-full items-center justify-between overflow-hidden rounded-xl border px-3.5 text-left text-sm font-medium transition ${
                  isSelected
                    ? 'border-slate-900 text-slate-950'
                    : 'border-slate-200 text-slate-800 hover:border-slate-300'
                }`}
              >
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute inset-y-0 left-0 transition-all duration-500 ease-out ${barClass}`}
                  style={{ width: `${pct}%` }}
                />
                <span className="relative z-10 flex items-center gap-2 truncate pr-2">
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-slate-900" aria-hidden="true" />}
                  <span className="truncate">{label}</span>
                </span>
                <span className="relative z-10 shrink-0 font-mono text-xs text-slate-700 tabular-nums">
                  <strong className="text-slate-900">{pct}%</strong>
                  <span className="ml-1.5 text-slate-500">({count})</span>
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Real-Time Fan Chat */}
      <section
        aria-label="Live fan chat"
        className="flex h-[390px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xs"
      >
        <div className="border-b border-slate-100 px-5 py-3">
          <h3 className="font-display text-lg font-bold text-slate-900">Fan Zone Chat</h3>
          <p className="text-xs text-slate-500">Live updates · Last 50 messages · Limit 5 per 10s</p>
        </div>

        <div ref={listRef} className="flex-1 space-y-3 overflow-y-auto p-4">
          {messages.length === 0 ? (
            <div className="py-10 text-center">
              <p className="text-sm font-medium text-slate-700">Be the first to cheer</p>
              <p className="mt-1 text-xs text-slate-500">Share reactions and predictions with fans watching live.</p>
            </div>
          ) : (
            messages.map((msg) => {
              const isMine = user ? user.id === msg.userId : false;
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isMine ? 'items-end' : 'items-start'}`}
                >
                  <div className="mb-0.5 flex items-center gap-1.5 text-[11px] text-slate-500">
                    <span className="font-semibold text-slate-700">{msg.userName}</span>
                    {msg.userRole === 'admin' && (
                      <span className="font-medium text-blue-700">· Host</span>
                    )}
                    <span className="font-mono text-[10px] text-slate-400 tabular-nums">
                      {new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                    </span>
                  </div>
                  <div
                    className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm leading-snug ${
                      isMine
                        ? 'bg-slate-900 text-white'
                        : 'bg-slate-100 text-slate-800'
                    }`}
                  >
                    {msg.text}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="border-t border-slate-100 p-3">
          {activeError && (
            <div
              role="alert"
              className="mb-2 rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
            >
              {activeError}
            </div>
          )}
          <form onSubmit={handleSend} className="flex items-center gap-2">
            <input
              type="text"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                if (localError) setLocalError(null);
                if (chatError) onClearChatError();
              }}
              placeholder={user ? 'Cheer, react, or banter...' : 'Join as Stadium Fan...'}
              aria-label="Chat message"
              maxLength={400}
              className="min-h-[44px] flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-600/15"
            />
            <button
              type="submit"
              disabled={sending || text.trim().length === 0}
              aria-label="Send chat message"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl bg-slate-900 text-white transition hover:bg-slate-800 disabled:opacity-40"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
            </button>
          </form>
        </div>
      </section>
    </div>
  );
}
