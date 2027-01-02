// The app's information dialogs — the fair-price method, the glossary, privacy,
// what's new and the workbook format guide. Each opens from every button with its
// class (so a new caller costs nothing) and closes from its own ✕; Escape, the
// focus trap and the backdrop click are core/overlays.js.

// Wired once at start-up (app.js).
import { closeOverlay, openOverlay } from '../core/overlays.js';

export function wireInfoDialogs() {
  // Fair-price method dialog. Three openers: the board's confidence button, and
  // the demo page's and Welcome tab's "How the fair price works" links — the
  // method is the same explanation whichever side of the login you are on.
  [...document.querySelectorAll('.method-open')].forEach(btn => {
    btn.addEventListener('click', () => openOverlay('method-modal'));
  });
  document.getElementById('method-close').addEventListener('click', () => closeOverlay('method-modal'));

  // Glossary dialog — every term, defined once, reachable from the logged-out
  // demo page and the signed-in Welcome tab alike.
  [...document.querySelectorAll('.glossary-open')].forEach(btn => {
    btn.addEventListener('click', () => openOverlay('glossary-modal'));
  });
  document.getElementById('glossary-close').addEventListener('click', () => closeOverlay('glossary-modal'));

  // Privacy + What's-new dialogs — the launch trust surfaces, opened by class from
  // the app-wide footer (reachable from every tab and logged out).
  [...document.querySelectorAll('.privacy-open')].forEach(btn => {
    btn.addEventListener('click', () => openOverlay('privacy-modal'));
  });
  document.getElementById('privacy-close').addEventListener('click', () => closeOverlay('privacy-modal'));
  [...document.querySelectorAll('.changelog-open')].forEach(btn => {
    btn.addEventListener('click', () => openOverlay('changelog-modal'));
  });
  document.getElementById('changelog-close').addEventListener('click', () => closeOverlay('changelog-modal'));

  // Format guide modal
  document.getElementById('guide-btn').addEventListener('click', () => openOverlay('guide-modal'));
  document.getElementById('guide-close').addEventListener('click', () => closeOverlay('guide-modal'));
}
