// The cross-filter selection: one shared set of products (state.selectedProducts),
// ticked on any board row or added from a comparison chart, that drives both
// comparison charts and the scatter highlight. Capped at COMPARE_CAP.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { cmpHist, cmpSvb } from '../charts/compare.js';
import { renderScatterChart } from '../charts/scatter.js';
import { COMPARE_CAP } from '../core/palette.js';
import { state } from '../core/state.js';

// ── Cross-filter selection controller ──
// Every mutation of the shared product selection goes through here, then
// refreshSelectionViews() re-syncs all the surfaces in one place: the board row
// checkboxes, both comparison charts (Product mode) and the scatter highlight.
export function toggleSelection(name, on) {
  if (on) {
    if (state.selectedProducts.has(name)) return;
    if (state.selectedProducts.size >= COMPARE_CAP) {   // keep the selection == what's chartable
      syncSelectionCheckboxes();                  // revert the box the user just ticked
      flashSelectionNote(`Up to ${COMPARE_CAP} products at once — remove one first.`);
      return;
    }
    state.selectedProducts.add(name);
  } else {
    state.selectedProducts.delete(name);
  }
  refreshSelectionViews();
}
export function clearSelection() {
  if (!state.selectedProducts.size) return;
  state.selectedProducts.clear();
  refreshSelectionViews();
}

// Drop selected names no longer in the data (after a reload), so the count/clear
// bar and the charts stay honest.
export function pruneSelection() {
  const names = new Set(state.products.map(p => p.name));
  [...state.selectedProducts].forEach(n => { if (!names.has(n)) state.selectedProducts.delete(n); });
}
// Reflect the selection onto every rendered row checkbox (a product added via a
// chart picker must tick its board box too; a board re-render reads the set).
function syncSelectionCheckboxes() {
  document.querySelectorAll('.sel-check').forEach(cb => { cb.checked = state.selectedProducts.has(cb.dataset.name); });
}
function refreshSelectionViews() {
  syncSelectionCheckboxes();
  cmpHist.syncSelection();     // both comparison views re-pull their Product-mode series
  cmpSvb.syncSelection();
  renderScatterChart();        // cross-highlight the selected points
  renderSelectionBar();        // the count + clear control
}
let selectionNoteTimer = null;
function flashSelectionNote(msg) {
  const el = document.getElementById('selection-note');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(selectionNoteTimer);
  selectionNoteTimer = setTimeout(() => { el.hidden = true; }, 2600);
}
export function renderSelectionBar() {
  const bar = document.getElementById('chart-selection');
  if (!bar) return;
  const n = state.selectedProducts.size;
  bar.hidden = n === 0;
  const count = document.getElementById('selection-count');
  if (count) count.textContent = n === 1 ? '1 product selected' : `${n} products selected`;
}
// The board-row checkbox that toggles a product in the shared selection. Product
// names are already inlined unescaped across the board rows (admin-controlled
// data), so the checkbox matches the row it sits in.
export function selCheckbox(name) {
  return `<input type="checkbox" class="sel-check" data-name="${name}"${state.selectedProducts.has(name) ? ' checked' : ''} aria-label="Select ${name} to compare in the charts">`;
}

// Wired once at start-up (app.js).
export function wireSelection() {
  // Cross-filter: a board-row checkbox toggles its product in the shared selection
  // that drives every chart. Delegated (one document listener) so it survives every
  // board re-render across all three lenses.
  document.addEventListener('change', e => {
    const cb = e.target.closest('.sel-check');
    if (!cb) return;
    toggleSelection(cb.dataset.name, cb.checked);
  });
  document.getElementById('clear-selection').addEventListener('click', clearSelection);
}
