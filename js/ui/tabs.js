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
