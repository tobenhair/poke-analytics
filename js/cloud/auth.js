// Sign-in and the account: the auth overlay, the demo-vs-app switch
// (setAuthedUI), password change / recovery, account deletion, and the
// profile-menu wiring.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { updateTable } from '../analysis/board.js';
import { downloadFullBackup } from './backup.js';
import { reportClientError } from './beacons.js';
import { SB_CFG } from './client.js';
import { resolveCardmarketIds, saveToSupabase, syncCatalog } from './save.js';
import { closeOverlay, openOverlay } from '../core/overlays.js';
import { state } from '../core/state.js';
import { renderAlerts } from '../portfolio/alerts.js';
import { renderPortfolio } from '../portfolio/holdings.js';

export function showAuthOverlay(show) {
  // Routed through the shared modal helpers so the overlay traps focus and
  // returns it to whatever opened it (the demo page's Sign in button).
  if (show) openOverlay('auth-overlay', '#auth-email'); else closeOverlay('auth-overlay');
}

function showDemo(show) {
  document.getElementById('demo-page').classList.toggle('open', show);
}

function showAuthError(msg) {
  const el = document.getElementById('auth-error');
  if (!msg) { el.style.display = 'none'; return; }
  el.textContent = msg;
  el.style.display = 'block';
}

// Opens the password form. Two entry points: the header's Change password
// button (signed in, deliberate), and a recovery link (locked out, just landed
// back on the page). Module-level because onAuthStateChange fires outside
// wireAuthControls' scope.
function openPasswordForm(isRecovery) {
  document.getElementById('account-password').value = '';
  document.getElementById('account-password2').value = '';
  accountMsg('');
  document.getElementById('account-heading').textContent = isRecovery ? 'Set a new password' : 'Change password';
  document.getElementById('account-intro').textContent = isRecovery
    ? 'Your reset link signed you in. Choose a new password to finish — this link is single-use.'
    : "Set a new password for your account. You'll stay signed in.";
  openOverlay('account-overlay', '#account-password');   // focuses the first field, traps Tab
}

export const openPasswordRecovery = () => openPasswordForm(true);

// Message inside the change-password modal (isError toggles red vs green).
function accountMsg(msg, isError) {
  const el = document.getElementById('account-msg');
  if (!msg) { el.style.display = 'none'; return; }
  el.textContent = msg;
  el.style.background = isError ? 'rgba(232,71,63,0.08)' : 'rgba(127,212,147,0.08)';
  el.style.border    = '1px solid ' + (isError ? 'rgba(232,71,63,0.2)' : 'rgba(127,212,147,0.25)');
  el.style.borderLeft = '3px solid ' + (isError ? 'var(--accent2)' : 'var(--accent4)');
  el.style.color     = isError ? '#e8a0a0' : '#9fd9ad';
  el.style.display   = 'block';
}

// Delete-account dialog: reset it, show the account email the user must retype,
// disable the confirm button until it matches, then open. Never shown to the
// admin (the menu item is .not-admin-only), and the Edge Function refuses the
// admin too — deleting them would cascade-wipe the shared dataset.
function openDeleteAccountForm() {
  const input = document.getElementById('delete-account-confirm');
  input.value = '';
  document.getElementById('delete-account-email').textContent = (state.sbUser && state.sbUser.email) || '';
  document.getElementById('delete-account-btn-confirm').disabled = true;
  deleteAccountMsg('');
  openOverlay('delete-account-overlay', '#delete-account-confirm');
}

// Message inside the delete-account modal (isError toggles red vs green).
function deleteAccountMsg(msg, isError) {
  const el = document.getElementById('delete-account-msg');
  if (!msg) { el.style.display = 'none'; return; }
  el.textContent = msg;
  el.style.background = isError ? 'rgba(232,71,63,0.08)' : 'rgba(127,212,147,0.08)';
  el.style.border    = '1px solid ' + (isError ? 'rgba(232,71,63,0.2)' : 'rgba(127,212,147,0.25)');
  el.style.borderLeft = '3px solid ' + (isError ? 'var(--accent2)' : 'var(--accent4)');
  el.style.color     = isError ? '#e8a0a0' : '#9fd9ad';
  el.style.display   = 'block';
}

// Reflect signed-in state in the UI. Every signed-in user gets `sb-authed`
// (sign-out + change-password + shared data). Only the admin — the account
// whose UUID matches SUPABASE_CONFIG.adminUserId — gets `is-admin`, which
// reveals Data Entry and cloud-save. This is UI gating only; the database's
// write policies (supabase/schema.sql) are what actually enforce admin-only
// writes, so a non-admin who forced the UI open still can't save.
export function setAuthedUI(user) {
  state.sbUser = user || null;
  const root = document.documentElement;
  if (state.sbUser) {
    const isAdmin = !!SB_CFG.adminUserId && state.sbUser.id === SB_CFG.adminUserId;
    root.classList.add('sb-authed');
    root.classList.toggle('is-admin', isAdmin);
    document.getElementById('auth-user-email').textContent = state.sbUser.email || '';
    showAuthOverlay(false);
    showDemo(false);          // signed in → full app
  } else {
    root.classList.remove('sb-authed', 'is-admin');
    document.getElementById('auth-user-email').textContent = '';
    state.holdings = {};            // clear the previous user's private portfolio
    state.alerts = {};              // …and their private price alerts
    state.sales = [];               // …and their recorded disposals
    state.purchases = [];           // …and their recorded buy events
    renderPortfolio();
    renderAlerts();
    updateTable();            // drop any alert flags from the board
    showAuthOverlay(false);   // don't force the login modal…
    showDemo(true);           // …show the pre-login demo instead
  }
}

// ── Auth control wiring (only meaningful when SB_ENABLED) ──
export function wireAuthControls() {
  const email = () => document.getElementById('auth-email').value.trim();
  const pass  = () => document.getElementById('auth-password').value;

  // Open the sign-in overlay from the demo page; close it back to the demo.
  // Two openers — the header button and the one closing the pitch — because
  // the page is long enough that scrolling back up to sign in is friction.
  // Delegated so it also covers the sign-in button the demo Where-to-start
  // teaser injects into a locked lens (rendered after this runs).
  document.addEventListener('click', e => {
    if (!e.target.closest('.signin-open')) return;
    showAuthError('');
    showAuthOverlay(true);   // moves focus to the first field itself
  });
  document.getElementById('auth-close').addEventListener('click', () => showAuthOverlay(false));

  document.getElementById('auth-signin-btn').addEventListener('click', async () => {
    showAuthError('');
    const { error } = await state.sbClient.auth.signInWithPassword({ email: email(), password: pass() });
    if (error) showAuthError(error.message);
  });

  document.getElementById('auth-signup-btn').addEventListener('click', async () => {
    showAuthError('');
    const { data, error } = await state.sbClient.auth.signUp({ email: email(), password: pass() });
    if (error) { showAuthError(error.message); return; }
    if (data && data.user && !data.session) {
      showAuthError('Account created — check your email to confirm, then sign in.');
    }
  });

  // Forgot password. Without this a locked-out user has no route back at all —
  // and since holdings and alerts are RLS-scoped to their account, they lose
  // their portfolio with it. Supabase mails a recovery link; returning through
  // it fires PASSWORD_RECOVERY, which opens the change-password dialog below.
  document.getElementById('auth-forgot-btn').addEventListener('click', async () => {
    showAuthError('');
    const addr = email();
    if (!addr) { showAuthError('Enter your email address first, then choose “Forgot your password?”.'); return; }
    const { error } = await state.sbClient.auth.resetPasswordForEmail(addr, {
      // Back to this page: the recovery token arrives in the URL fragment and
      // the SDK turns it into a PASSWORD_RECOVERY event on load.
      redirectTo: window.location.href.split('#')[0],
    });
    showAuthError(error
      ? error.message
      : `If an account exists for ${addr}, a reset link is on its way. Open it on this device to set a new password.`);
  });

  document.getElementById('auth-password').addEventListener('keydown', e => {
    if (e.key === 'Enter') document.getElementById('auth-signin-btn').click();
  });

  document.getElementById('auth-signout-btn').addEventListener('click', async () => {
    await state.sbClient.auth.signOut();
  });

  document.getElementById('save-cloud-btn').addEventListener('click', saveToSupabase);
  document.getElementById('resolve-ids-btn').addEventListener('click', resolveCardmarketIds);
  document.getElementById('sync-catalog-btn').addEventListener('click', syncCatalog);
  document.getElementById('backup-db-btn').addEventListener('click', downloadFullBackup);

  // ── Change password (signed-in only) ──
  const openAccount = () => openPasswordForm(false);
  const closeAccount = () => closeOverlay('account-overlay');

  document.getElementById('change-pw-btn').addEventListener('click', openAccount);
  document.getElementById('account-close').addEventListener('click', closeAccount);

  // ── Delete account (self-service, signed-in non-admin) ──
  document.getElementById('delete-account-btn').addEventListener('click', openDeleteAccountForm);
  document.getElementById('delete-account-close').addEventListener('click', () => closeOverlay('delete-account-overlay'));
  const delConfirmInput = document.getElementById('delete-account-confirm');
  const delConfirmBtn = document.getElementById('delete-account-btn-confirm');
  // Enable the destructive button only when the typed email matches the account.
  delConfirmInput.addEventListener('input', () => {
    const typed = delConfirmInput.value.trim().toLowerCase();
    const own = ((state.sbUser && state.sbUser.email) || '').toLowerCase();
    delConfirmBtn.disabled = !own || typed !== own;
  });
  const submitDeleteAccount = async () => {
    if (delConfirmBtn.disabled) return;
    delConfirmBtn.disabled = true;
    deleteAccountMsg('Deleting your account…', false);
    try {
      const { error } = await state.sbClient.functions.invoke('delete-account');
      if (error) throw error;
      deleteAccountMsg('✓ Account deleted. Signing you out…', false);
      // The user row is gone; end the session so the app returns to the demo.
      setTimeout(async () => { await state.sbClient.auth.signOut(); closeOverlay('delete-account-overlay'); }, 1200);
    } catch (err) {
      delConfirmBtn.disabled = false;
      reportClientError({ message: 'Account deletion failed: ' + (err.message || err), stack: err.stack });
      deleteAccountMsg('✕ ' + (err.message || 'Could not delete the account. Please try again.'), true);
    }
  };
  delConfirmBtn.addEventListener('click', submitDeleteAccount);
  delConfirmInput.addEventListener('keydown', e => { if (e.key === 'Enter') submitDeleteAccount(); });

  // Profile menu: a disclosure holding the account actions, so the header stays
  // one compact control on a phone instead of an email + two buttons that
  // overflowed. Not a modal — just open/close with focus return, an outside-click
  // and Escape to dismiss, and close after choosing an item (which opens the
  // account overlay or signs out).
  (function wireProfileMenu() {
    const trigger = document.getElementById('profile-btn');
    const menu = document.getElementById('profile-menu');
    if (!trigger || !menu) return;
    const onDocClick = (e) => { if (!menu.contains(e.target) && !trigger.contains(e.target)) closeMenu(false); };
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(true); } };
    function openMenu() {
      menu.hidden = false;
      trigger.setAttribute('aria-expanded', 'true');
      document.addEventListener('click', onDocClick, true);
      document.addEventListener('keydown', onKey);
      const first = menu.querySelector('button');
      if (first) first.focus();
    }
    function closeMenu(returnFocus) {
      if (menu.hidden) return;
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onDocClick, true);
      document.removeEventListener('keydown', onKey);
      if (returnFocus) trigger.focus();
    }
    trigger.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden ? openMenu() : closeMenu(false); });
    menu.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => closeMenu(false)));
  })();

  const submitNewPassword = async () => {
    const pw  = document.getElementById('account-password').value;
    const pw2 = document.getElementById('account-password2').value;
    if (pw.length < 6)  { accountMsg('Password must be at least 6 characters.', true); return; }
    if (pw !== pw2)     { accountMsg('Passwords do not match.', true); return; }
    const btn = document.getElementById('account-save-btn');
    btn.disabled = true;
    accountMsg('Updating…', false);
    const { error } = await state.sbClient.auth.updateUser({ password: pw });
    btn.disabled = false;
    if (error) { accountMsg(error.message, true); return; }
    accountMsg('✓ Password updated.', false);
    setTimeout(closeAccount, 1200);
  };
  document.getElementById('account-save-btn').addEventListener('click', submitNewPassword);
  document.getElementById('account-password2').addEventListener('keydown', e => {
    if (e.key === 'Enter') submitNewPassword();
  });
}
