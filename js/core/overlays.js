// Dialogs: open/close with focus management, the closer registry, and the
// topmost-overlay lookup the keyboard trap uses (WCAG 2.4.3, 4.1.2).
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs at import time except building constants.

// Every .modal-overlay is a real dialog (role/aria-modal/accessible name in the
// markup). This adds the behaviour those attributes promise: opening moves
// focus inside, Tab is trapped while it is open, Escape dismisses the topmost
// one, and closing returns focus to whatever opened it. Without the trap a
// keyboard user tabs invisibly through the page *behind* the overlay — measured
// as 6/6 Tab presses landing on background controls.
const FOCUSABLE_SEL = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Per-overlay return target: overlays can stack (the enlarged chart opens over
// the drill-down), so each remembers its own opener.
const modalReturnFocus = new Map();

// offsetParent is null for anything display:none — skips the .sb-only /
// .admin-only controls that are present but hidden.
export const focusablesIn = el => [...el.querySelectorAll(FOCUSABLE_SEL)].filter(n => n.offsetParent !== null);

// focusSelector: where to put focus on open. Default is the dialog container
// itself (tabindex="-1"), so a screen reader announces the dialog and its
// heading rather than "Close, button"; the form overlays name their first
// field instead, which is what a person came to type in.
export function openOverlay(id, focusSelector) {
  const overlay = document.getElementById(id);
  if (!overlay || overlay.classList.contains('open')) return;
  modalReturnFocus.set(id, document.activeElement);
  overlay.classList.add('open');
  const dialog = overlay.querySelector('.modal') || overlay;
  const target = focusSelector && overlay.querySelector(focusSelector);
  (target || dialog).focus();
}

export function closeOverlay(id) {
  const overlay = document.getElementById(id);
  if (!overlay || !overlay.classList.contains('open')) return;
  overlay.classList.remove('open');
  const back = modalReturnFocus.get(id);
  modalReturnFocus.delete(id);
  // Only return focus if the invoking element is still on the page and visible
  // (a board row can be re-rendered away while the drill-down is open).
  if (back && document.contains(back) && back.offsetParent !== null) back.focus();
}

// Overlays that need more than a class removed on close register a closer.
const OVERLAY_CLOSERS = {};

export function registerOverlayCloser(id, fn) { OVERLAY_CLOSERS[id] = fn; }

export const topOverlay = () => [...document.querySelectorAll('.modal-overlay.open')].pop() || null;

export function dismissTopOverlay() {
  const top = topOverlay();
  if (!top) return false;
  (OVERLAY_CLOSERS[top.id] || (() => closeOverlay(top.id)))();
  return true;
}

// Every .modal-overlay: Escape closes the top one, Tab stays inside it, and a
// backdrop click closes it. Wired once at start-up (app.js).
export function wireOverlays() {
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') { dismissTopOverlay(); return; }
    if (e.key !== 'Tab') return;
    const open = topOverlay();
    if (!open) return;
    const items = focusablesIn(open);
    if (!items.length) { e.preventDefault(); return; }
    const first = items[0], last = items[items.length - 1];
    const outside = !open.contains(document.activeElement);
    if (e.shiftKey && (document.activeElement === first || outside)) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (document.activeElement === last || outside)) { e.preventDefault(); first.focus(); }
  });

  // Backdrop click closes, for every overlay.
  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', e => {
      if (e.target === e.currentTarget) dismissTopOverlay();
    });
  });
}
