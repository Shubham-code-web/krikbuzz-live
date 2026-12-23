import { useEffect, useRef, useState } from 'react';
import { X, ShieldCheck } from 'lucide-react';
import { api, ApiError } from '../lib/api.ts';
import type { User } from '../shared/types.ts';

interface AuthModalProps {
  open: boolean;
  onClose: () => void;
  onAuthenticated: (token: string, user: User) => void;
  initialTab?: 'login' | 'signup';
}

export function AuthModal({ open, onClose, onAuthenticated, initialTab = 'login' }: AuthModalProps) {
  const [tab, setTab] = useState<'login' | 'signup' | 'admin'>(initialTab);
  const [adminClaimOpen, setAdminClaimOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setError(null);
    api
      .getAuthStatus()
      .then((res) => setAdminClaimOpen(res.adminClaimOpen))
      .catch(() => setAdminClaimOpen(false));
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res =
        tab === 'login'
          ? await api.login(email, password)
          : tab === 'signup'
            ? await api.signup(email, password, name)
            : await api.claimAdmin(email, password, name || 'Match Admin');
      onAuthenticated(res.token, res.user);
      setEmail('');
      setPassword('');
      setName('');
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="auth-modal-title" className="font-display text-2xl font-bold tracking-tight text-slate-900">
              {tab === 'login' ? 'Sign In to Krikbuzz' : tab === 'signup' ? 'Create Fan Account' : 'First-Run Admin Setup'}
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              {tab === 'admin'
                ? 'Claim the single match operator account to unlock live ball simulation.'
                : 'Predict overs, climb the leaderboard, and join live match chat.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close sign in dialog"
            className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-5 flex items-center gap-1 rounded-lg bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => { setTab('login'); setError(null); }}
            className={`flex-1 whitespace-nowrap rounded-md px-3 py-2 text-xs font-semibold transition ${
              tab === 'login' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => { setTab('signup'); setError(null); }}
            className={`flex-1 whitespace-nowrap rounded-md px-3 py-2 text-xs font-semibold transition ${
              tab === 'signup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Sign Up
          </button>
          {adminClaimOpen && (
            <button
              type="button"
              onClick={() => { setTab('admin'); setError(null); }}
              className={`flex-1 whitespace-nowrap rounded-md px-3 py-2 text-xs font-semibold transition ${
                tab === 'admin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Claim Admin
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          {tab !== 'login' && (
            <div>
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700">
                Display Name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                maxLength={60}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={tab === 'admin' ? 'Match Operator' : 'e.g. Aarav Sharma'}
                className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-600/15"
              />
            </div>
          )}

          <div>
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="fan@example.com"
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-600/15"
            />
          </div>

          <div>
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
              Password
            </label>
            <input
              id="auth-password"
              type="password"
              required
              minLength={tab === 'admin' ? 8 : 6}
              autoComplete={tab === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={tab === 'admin' ? 'At least 8 characters' : 'At least 6 characters'}
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm text-slate-900 outline-none transition focus:border-blue-600 focus:bg-white focus:ring-2 focus:ring-blue-600/15"
            />
          </div>

          {error && (
            <div role="alert" className="rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
          >
            {tab === 'admin' && <ShieldCheck className="h-4 w-4" aria-hidden="true" />}
            {submitting
              ? 'Please wait...'
              : tab === 'login'
                ? 'Sign In'
                : tab === 'signup'
                  ? 'Create Account'
                  : 'Claim Admin Access'}
          </button>
        </form>
      </div>
    </div>
  );
}
