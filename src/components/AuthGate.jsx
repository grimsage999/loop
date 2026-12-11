import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { signInAnonymously } from 'firebase/auth';
import { signUpEmail, signInEmail, linkGuestToEmail } from '../lib/auth';

const FRIENDLY_ERRORS = {
  'auth/invalid-email': 'That email address does not look valid.',
  'auth/missing-password': 'Please enter a password.',
  'auth/weak-password': 'Password must be at least 6 characters.',
  'auth/email-already-in-use':
    'An account with this email already exists. Use Sign in instead.',
  'auth/invalid-credential': 'Email or password is incorrect.',
  'auth/user-not-found': 'No account with that email. Use Create account.',
  'auth/wrong-password': 'Email or password is incorrect.',
  'auth/too-many-requests': 'Too many attempts. Wait a moment and try again.',
  'auth/network-request-failed': 'Network error. Check your connection and retry.',
  'auth/operation-not-allowed':
    'Email sign-in is not enabled for this Firebase project yet (Authentication → Sign-in method).',
};

function friendlyError(err) {
  return (
    (err && err.code && FRIENDLY_ERRORS[err.code]) ||
    (err && err.code ? `Sign-in failed (${err.code}).` : 'Sign-in failed. Please try again.')
  );
}

export default function AuthGate({ auth, guestSupported = true, onGuestStarted, authFatal, onTryDemo }) {
  const [mode, setMode] = useState('signin'); // 'signin' | 'signup'
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      if (mode === 'signup' && auth.currentUser && auth.currentUser.isAnonymous) {
        // Preserve the guest session's data by linking credentials to it.
        await linkGuestToEmail({ auth, email, password, displayName: name });
      } else if (mode === 'signup') {
        await signUpEmail({ auth, email, password, displayName: name });
      } else {
        await signInEmail({ auth, email, password });
      }
      // onAuthStateChanged in App picks up the new session.
    } catch (err) {
      console.error('Auth failed:', err);
      setError(friendlyError(err));
      setBusy(false);
    }
  };

  const continueAsGuest = async () => {
    setError(null);
    setBusy(true);
    try {
      await signInAnonymously(auth);
      if (onGuestStarted) onGuestStarted();
    } catch (err) {
      console.error('Guest sign-in failed:', err);
      setError(
        err?.code === 'auth/operation-not-allowed'
          ? 'Anonymous sessions are not enabled for this Firebase project (Authentication → Sign-in method).'
          : friendlyError(err)
      );
      setBusy(false);
    }
  };

  return (
    <main
      className="min-h-screen bg-[#FAF9F6] text-[#1C1B1A] flex items-center justify-center px-4 font-sans antialiased"
      aria-label="Sign in to Loop"
    >
      <div className="w-full max-w-sm">
        {authFatal && (
          <div
            role="alert"
            className="mb-4 px-3 py-2.5 rounded-xl bg-red-50 border border-red-200 text-sm text-red-800"
          >
            {authFatal}
          </div>
        )}
        <div className="flex items-center gap-2.5 mb-8 justify-center">
          <div className="w-9 h-9 rounded-xl bg-[#E05A47] flex items-center justify-center text-white shadow-sm">
            <RefreshCw className="w-4.5 h-4.5 stroke-[2.5]" />
          </div>
          <span className="text-2xl font-bold tracking-tight">Loop</span>
        </div>

        <div className="bg-white rounded-2xl border border-[#E6E2D8] p-6 shadow-sm">
          <h1 className="text-lg font-semibold mb-1">
            {mode === 'signin' ? 'Sign in' : 'Create your account'}
          </h1>
          <p className="text-sm text-[#7A766F] mb-5">
            Store checklists are shared with your team. Sign in to access your store.
          </p>

          <form onSubmit={submit} className="space-y-3" noValidate>
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-[#5C5954] mb-1">
                  Display name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  autoComplete="name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  className="w-full rounded-lg border border-[#CFC9BC] px-3 py-2 text-sm bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47] focus:border-transparent"
                  placeholder="How teammates will see you"
                />
              </div>
            )}
            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-[#5C5954] mb-1">
                Email
              </label>
              <input
                id="auth-email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-lg border border-[#CFC9BC] px-3 py-2 text-sm bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47] focus:border-transparent"
                placeholder="you@store.example"
              />
            </div>
            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-[#5C5954] mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-lg border border-[#CFC9BC] px-3 py-2 text-sm bg-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47] focus:border-transparent"
                placeholder="At least 6 characters"
              />
            </div>

            {error && (
              <p role="alert" className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-[#E05A47] text-white text-sm font-semibold py-2.5 hover:bg-[#c94d3c] transition-colors disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47] focus-visible:ring-offset-2"
            >
              {busy ? 'Working…' : mode === 'signin' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <button
            type="button"
            onClick={() => {
              setMode(mode === 'signin' ? 'signup' : 'signin');
              setError(null);
            }}
            className="w-full text-sm text-[#7A766F] hover:text-[#1C1B1A] mt-4 py-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47] rounded"
          >
            {mode === 'signin' ? (
              <>
                New here? <span className="font-medium text-[#E05A47]">Create an account</span>
              </>
            ) : (
              <>
                Already have an account? <span className="font-medium text-[#E05A47]">Sign in</span>
              </>
            )}
          </button>
        </div>

        {onTryDemo && (
          <button
            type="button"
            onClick={onTryDemo}
            className="w-full mt-4 py-3 rounded-xl border-2 border-dashed border-[#E05A47]/50 bg-[#E05A47]/5 text-sm font-medium text-[#1C1B1A] hover:bg-[#E05A47]/10 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47]"
          >
            Try the demo — no account needed
            <span className="block text-xs font-normal text-[#7A766F] mt-0.5">
              Explore a sample store. Nothing is saved.
            </span>
          </button>
        )}

        {!authFatal && (
          <button
            type="button"
            onClick={continueAsGuest}
            disabled={busy}
            className="w-full text-sm text-[#7A766F] hover:text-[#1C1B1A] mt-4 py-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#E05A47] rounded disabled:opacity-60"
          >
            Continue as guest (temporary session)
          </button>
        )}
      </div>
    </main>
  );
}
