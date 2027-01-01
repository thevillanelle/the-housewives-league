import { type User } from '@supabase/supabase-js';
import { supabase } from './lib/supabase';

let currentUser: User | null = null;
const authChangeListeners: Array<(user: User | null) => void> = [];

export function getCurrentUser(): User | null { return currentUser; }

export function onAuthChange(cb: (user: User | null) => void) {
  authChangeListeners.push(cb);
}

let notifiedUserId: string | null | undefined;

/** Only speaks up when the person changes, not each time Supabase refreshes their session. */
function notifyAuthChange() {
  const id = currentUser?.id ?? null;
  if (id === notifiedUserId) return;
  notifiedUserId = id;
  authChangeListeners.forEach(cb => cb(currentUser));
}

async function syncUser() {
  if (!supabase) return;
  const { data } = await supabase.auth.getUser();
  currentUser = data.user ?? null;
  updateNavUserState();
  notifyAuthChange();
}

function updateNavUserState() {
  const signInBtn = document.getElementById('nav-sign-in');
  const userChip = document.getElementById('nav-user-chip');
  const userEmail = document.getElementById('nav-user-email');

  if (currentUser) {
    if (signInBtn) signInBtn.style.display = 'none';
    if (userChip) userChip.style.display = 'flex';
    if (userEmail) userEmail.textContent = currentUser.email ?? 'Signed In';
  } else {
    if (signInBtn) signInBtn.style.display = '';
    if (userChip) userChip.style.display = 'none';
  }
}

export function initAuth() {
  if (!supabase) {
    const signInBtn = document.getElementById('nav-sign-in');
    if (signInBtn) signInBtn.style.display = 'none';
    return;
  }

  syncUser();

  supabase.auth.onAuthStateChange((event, session) => {
    currentUser = session?.user ?? null;
    updateNavUserState();
    // They followed the link in a password reset email.
    if (event === 'PASSWORD_RECOVERY') { openAuthModal(); setAuthMode('reset'); }
    else if (event === 'SIGNED_IN' && authMode !== 'reset') closeAuthModal();
    notifyAuthChange();
  });

  document.getElementById('nav-sign-in')?.addEventListener('click', openAuthModal);
  document.getElementById('auth-modal-close')?.addEventListener('click', closeAuthModal);
  document.getElementById('auth-modal-overlay')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeAuthModal();
  });
  document.getElementById('nav-user-sign-out')?.addEventListener('click', async () => {
    await supabase!.auth.signOut();
  });

  document.getElementById('auth-tab-signin')?.addEventListener('click', () => setAuthMode('signin'));
  document.getElementById('auth-tab-signup')?.addEventListener('click', () => setAuthMode('signup'));
  document.getElementById('auth-forgot')?.addEventListener('click', () => setAuthMode('forgot'));

  document.getElementById('auth-submit')?.addEventListener('click', handleAuthSubmit);
  document.getElementById('auth-password')?.addEventListener('keydown', (e) => {
    if ((e as KeyboardEvent).key === 'Enter') handleAuthSubmit();
  });
}

type AuthMode = 'signin' | 'signup' | 'forgot' | 'reset';

const SUBMIT_LABELS: Record<AuthMode, string> = {
  signin: 'Sign In', signup: 'Create Account', forgot: 'Email Me a Reset Link', reset: 'Save New Password',
};

let authMode: AuthMode = 'signin';

function setAuthMode(mode: AuthMode) {
  authMode = mode;
  document.getElementById('auth-tab-signin')?.classList.toggle('active', mode === 'signin' || mode === 'forgot');
  document.getElementById('auth-tab-signup')?.classList.toggle('active', mode === 'signup');
  const show = (id: string, on: boolean) => { document.getElementById(id)!.style.display = on ? '' : 'none'; };
  show('auth-tabs', mode !== 'reset');
  show('auth-email-field', mode !== 'reset');
  show('auth-password-field', mode !== 'forgot');
  show('auth-forgot', mode === 'signin');
  document.getElementById('auth-password-label')!.textContent = mode === 'reset' ? 'New password' : 'Password';
  (document.getElementById('auth-password') as HTMLInputElement).autocomplete =
    mode === 'signin' ? 'current-password' : 'new-password';
  document.getElementById('auth-submit')!.textContent = SUBMIT_LABELS[mode];
  clearAuthError();
}

export function openAuthModal() {
  document.getElementById('auth-modal-overlay')?.classList.add('open');
  setAuthMode('signin');
  (document.getElementById('auth-email') as HTMLInputElement).value = '';
  (document.getElementById('auth-password') as HTMLInputElement).value = '';
}

function closeAuthModal() {
  document.getElementById('auth-modal-overlay')?.classList.remove('open');
}

function clearAuthError() {
  const el = document.getElementById('auth-error');
  if (el) { el.style.display = 'none'; el.textContent = ''; }
}

function showAuthError(msg: string) {
  const el = document.getElementById('auth-error');
  if (el) { el.style.display = 'block'; el.textContent = msg; }
}

async function handleAuthSubmit() {
  if (!supabase) return;
  const { auth } = supabase;
  const email = (document.getElementById('auth-email') as HTMLInputElement).value.trim();
  const password = (document.getElementById('auth-password') as HTMLInputElement).value;
  const btn = document.getElementById('auth-submit') as HTMLButtonElement;
  const mode = authMode;

  clearAuthError();
  if ((mode !== 'reset' && !email) || (mode !== 'forgot' && !password)) {
    showAuthError(mode === 'forgot' ? 'Enter your email.' : mode === 'reset' ? 'Enter a new password.' : 'Email and password are required.');
    return;
  }

  btn.disabled = true;
  btn.textContent = 'Please wait…';
  const here = window.location.origin;
  const { error } = mode === 'signup' ? await auth.signUp({ email, password, options: { emailRedirectTo: here } })
    : mode === 'forgot' ? await auth.resetPasswordForEmail(email, { redirectTo: here })
    : mode === 'reset' ? await auth.updateUser({ password })
    : await auth.signInWithPassword({ email, password });
  btn.disabled = false;
  btn.textContent = SUBMIT_LABELS[mode];

  if (error) showAuthError(error.message);
  else if (mode === 'signup') showAuthError('Check your email to confirm your account.');
  else if (mode === 'forgot') showAuthError('If that email has an account, a reset link is on its way.');
  else if (mode === 'reset') { authMode = 'signin'; closeAuthModal(); }
}
