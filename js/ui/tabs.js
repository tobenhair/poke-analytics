// The tab bar — an ARIA tablist with a roving tabindex.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { recordView } from '../cloud/beacons.js';
import { initEntryTab } from '../entry/data-entry.js';

// The tab bar is an ARIA tablist: selection is mirrored into aria-selected and
// a roving tabindex (only the selected tab is a tab stop; ←/→ move between
// them), which is what lets a keyboard user reach the panes at all.
// Scoped to `.tab-bar .tab-btn` deliberately — two CTA buttons on the Welcome
// tab reuse .tab-btn for styling, carry no data-tab, and just forward a click
// to the real tab; treating them as tabs would blank the whole tab state.
export const tabButtons = [...document.querySelectorAll('.tab-bar .tab-btn')];
export function activateTab(btn, focusIt) {
  if (!btn || !btn.dataset.tab) return;
  tabButtons.forEach(b => {
    const on = b === btn;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
  if (focusIt) btn.focus();
  if (btn.dataset.tab === 'entry') initEntryTab();
  recordView(btn.dataset.tab);   // privacy-friendly, anonymous view count (no-op in static mode)
}

// Wired once at start-up (app.js).
export function wireTabs() {
  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => activateTab(btn, false));
    btn.addEventListener('keydown', e => {
      const keys = { ArrowRight: 1, ArrowLeft: -1 };
      if (!(e.key in keys) && e.key !== 'Home' && e.key !== 'End') return;
      // Hidden tabs (.sb-only / .admin-only) must be skipped, not landed on.
      const shown = tabButtons.filter(b => b.offsetParent !== null);
      if (!shown.length) return;
      e.preventDefault();
      const i = shown.indexOf(btn);
      const next = e.key === 'Home' ? shown[0]
        : e.key === 'End' ? shown[shown.length - 1]
        : shown[(i + keys[e.key] + shown.length) % shown.length];
      activateTab(next, true);
    });
  });

  // Welcome cards: the whole card navigates for the mouse; its title button is
  // the keyboard/screen-reader affordance, and its click bubbles to the card.
  document.querySelectorAll('.welcome-card').forEach(card => {
    const goto = card.querySelector('.card-title').dataset.goto;
    card.addEventListener('click', () => {
      document.querySelector(`.tab-bar .tab-btn[data-tab="${goto}"]`)?.click();
    });
  });
}
