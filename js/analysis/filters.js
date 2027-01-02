// Scope facets (type, era, set, price and age ranges) — one predicate,
// passesScope(), behind every analytical view — with their live counts, the
// More-filters disclosure, Reset, and the saved views (localStorage).
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { applyBoardLens, boardSets, renderBoard, updateTable } from './board.js';
import { analysisProducts, applyTypeFilter } from '../app.js';
import { setLogoKey } from '../core/sets.js';
import { state } from '../core/state.js';
import { eraForRelease, groupEras, recomputeScores, typeCategory } from '../../metrics.js';
import { updateKPIs } from './overview.js';

// The product pool the analytical charts and comparison views render — the two
// global scope filters (type category + era) applied, without the board's
// search/verdict filters or sort. One source of "what's in scope" so "show me
// only ETBs" or "only Scarlet & Violet" holds across every chart, not just the
// board table. activeType is a category (BOX/ETB/BUNDLE/PACK), so the ETB pill
// scopes to every Elite Trainer Box variant; activeEra is an ERAS key. The
// age-fit (fair prices) stays on analysisProducts() — the whole catalogue — so
// scoping the *display* here never changes a fair price.
export function visibleProducts() {
  return analysisProducts().filter(p => passesScope(p, null));
}
// One predicate for every combinable scope facet (type, era, set, price range, age
// range). `skip` names one facet to ignore — used for faceted counts: "how many
// match if you pick THIS value, given the other active facets". Search and verdict
// are board-refinements layered on top in getFiltered(), not scope facets, so they
// live outside this predicate. The age-fit still reads the whole analysisProducts()
// catalogue, so scoping the display here never moves a fair price.
function passesScope(p, skip) {
  if (skip !== 'type'  && state.activeType !== 'ALL' && typeCategory(p.type) !== state.activeType) return false;
  if (skip !== 'era'   && state.activeEra  !== 'ALL' && (eraForRelease(p.release) || {}).key !== state.activeEra) return false;
  if (skip !== 'set'   && state.activeSet  !== 'ALL' && setLogoKey(p.name) !== state.activeSet) return false;
  if (skip !== 'price') {
    if (state.priceMin != null && p.price < state.priceMin) return false;
    if (state.priceMax != null && p.price > state.priceMax) return false;
  }
  if (skip !== 'age') {
    if (state.ageMin != null && p.age < state.ageMin) return false;
    if (state.ageMax != null && p.age > state.ageMax) return false;
  }
  return true;
}

// ── Faceted filtering: live match counts on every discrete facet ──────────
// Each pill/option shows how many products it would match GIVEN the other active
// facets — passesScope() with that one dimension skipped. Rebuilt on every filter
// change (refreshFacetCounts), so a count and the board it scopes can never drift.
function scopedExcept(dim) { return analysisProducts().filter(p => passesScope(p, dim)); }
function fillFacetSelect(sel, items, current) {
  if (!sel) return;
  sel.innerHTML = '';
  items.forEach(it => {
    const o = document.createElement('option');
    o.value = it.value;
    o.textContent = `${it.label} (${it.count})`;
    sel.appendChild(o);
  });
  sel.value = current;
}
export function refreshFacetCounts() {
  // Era — independent of the Type pill; counted with era skipped.
  const eras = groupEras(analysisProducts());
  if (state.activeEra !== 'ALL' && !eras.some(e => e.key === state.activeEra)) state.activeEra = 'ALL';
  const eraPool = scopedExcept('era');
  fillFacetSelect(document.getElementById('era-filter'),
    [{ value: 'ALL', label: 'All eras', count: eraPool.length },
     ...eras.map(e => ({ value: e.key, label: e.label,
       count: eraPool.filter(p => (eraForRelease(p.release) || {}).key === e.key).length }))],
    state.activeEra);

  // Set — newest release first, like the board tree.
  const sets = boardSets(analysisProducts());
  if (state.activeSet !== 'ALL' && !sets.some(s => s.key === state.activeSet)) state.activeSet = 'ALL';
  const setPool = scopedExcept('set');
  fillFacetSelect(document.getElementById('set-filter'),
    [{ value: 'ALL', label: 'All sets', count: setPool.length },
     ...sets.map(s => ({ value: s.key, label: s.label,
       count: setPool.filter(p => setLogoKey(p.name) === s.key).length }))],
    state.activeSet);

  // Type pills — counted with type skipped.
  const typePool = scopedExcept('type');
  document.querySelectorAll('#type-filters .pill').forEach(pill => {
    const t = pill.dataset.type;
    const n = t === 'ALL' ? typePool.length : typePool.filter(p => typeCategory(p.type) === t).length;
    const span = pill.querySelector('.pill-count');
    if (span) span.textContent = n;
  });

  // Verdict — a board refinement over the fully-scoped pool (needs stamped verdicts).
  const vpool = visibleProducts();
  const vsel = document.getElementById('verdict-filter');
  if (vsel) {
    [['all', 'Verdict: All', null],
     ['good', 'Verdict: Deals (under fair)', 'good'],
     ['neutral', 'Verdict: Fair / no edge', 'neutral'],
     ['bad', 'Verdict: Overpriced', 'bad']].forEach(([value, label, tone], i) => {
      const n = tone == null ? vpool.length : vpool.filter(p => p.verdict && p.verdict.tone === tone).length;
      let o = vsel.options[i];
      if (!o) { o = document.createElement('option'); vsel.appendChild(o); }
      o.value = value; o.textContent = `${label} (${n})`;
    });
    vsel.value = state.verdictFilter;
  }

  updateFilterChrome();
}
// The More-filters badge (count of active advanced facets) and the reset control's
// visibility. "Advanced" = the facets behind the disclosure (set + the two ranges);
// type/era/search/verdict sit on the primary row.
export function updateFilterChrome() {
  const advActive = (state.activeSet !== 'ALL' ? 1 : 0) +
    (state.priceMin != null || state.priceMax != null ? 1 : 0) +
    (state.ageMin != null || state.ageMax != null ? 1 : 0);
  const badge = document.getElementById('more-filters-badge');
  if (badge) badge.textContent = advActive ? String(advActive) : '';
  const anyActive = advActive > 0 || state.activeType !== 'ALL' || state.activeEra !== 'ALL' ||
    state.verdictFilter !== 'all' || state.searchTerm.trim() !== '';
  const reset = document.getElementById('reset-filters');
  if (reset) reset.hidden = !anyActive;
}
// Era + Set dropdowns (with counts) are (re)built by refreshFacetCounts(); this
// keeps the original name as the data-load entry point (the render list calls
// it) — it also drops a still-selected era/set that left the data.
export function populateEraFilter() { refreshFacetCounts(); }
// ── The advanced-facet disclosure ────────────────────────────
export function setMoreFilters(open) {
  state.showMoreFilters = open;
  const row = document.getElementById('advanced-filters');
  const btn = document.getElementById('more-filters-btn');
  if (row) row.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}
// Read a range <input> as a number, or null when blank/invalid (an open end).
export function readRange(id) {
  const el = document.getElementById(id);
  if (!el) return null;
  const v = parseFloat(el.value);
  return Number.isFinite(v) ? v : null;
}
// Push every filter control's DOM to match the current state — after applyView()
// or resetFilters(). The era/set/verdict selects are also re-synced by
// refreshFacetCounts(), but the pills, search box and range inputs are not, so
// they must be set here.
function reflectFilterControls() {
  document.querySelectorAll('#type-filters .pill').forEach(p => {
    const on = p.dataset.type === state.activeType;
    p.classList.toggle('active', on);
    p.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v; };
  setVal('era-filter', state.activeEra);
  setVal('set-filter', state.activeSet);
  setVal('verdict-filter', state.verdictFilter);
  setVal('sort-select', state.sortKey);
  setVal('board-search', state.searchTerm);
  setVal('price-min', state.priceMin == null ? '' : state.priceMin);
  setVal('price-max', state.priceMax == null ? '' : state.priceMax);
  setVal('age-min',   state.ageMin   == null ? '' : state.ageMin);
  setVal('age-max',   state.ageMax   == null ? '' : state.ageMax);
}
export function resetFilters() {
  state.activeType = 'ALL'; state.activeEra = 'ALL'; state.activeSet = 'ALL'; state.verdictFilter = 'all';
  state.priceMin = state.priceMax = state.ageMin = state.ageMax = null;
  state.searchTerm = '';
  state.boardShowAll = false;
  // sortKey and the active lens are not filters — leave them as chosen.
  reflectFilterControls();
  applyTypeFilter();
}
// ── Saved views: a whole filter combo, named, persisted to localStorage ────
const SAVED_VIEWS_KEY = 'sta-saved-views';
export function loadSavedViews() {
  try { const v = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY)); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
export function persistSavedViews(views) {
  try { localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(views)); } catch (_) {}
}
export function captureView(name) {
  return { name, type: state.activeType, era: state.activeEra, set: state.activeSet, verdict: state.verdictFilter,
           priceMin: state.priceMin, priceMax: state.priceMax, ageMin: state.ageMin, ageMax: state.ageMax, sort: state.sortKey, search: state.searchTerm, lens: state.boardLens };
}
export function renderSavedViews() {
  const sel = document.getElementById('saved-views');
  if (!sel) return;
  const views = loadSavedViews();
  sel.innerHTML = '<option value="">Saved views…</option>';
  views.forEach(v => {
    const o = document.createElement('option');
    o.value = v.name; o.textContent = v.name;
    sel.appendChild(o);
  });
  sel.value = '';
  const del = document.getElementById('delete-view');
  if (del) del.disabled = views.length === 0;
}
export function applyView(v) {
  if (!v) return;
  state.activeType    = v.type ?? 'ALL';
  state.activeEra     = v.era ?? 'ALL';
  state.activeSet     = v.set ?? 'ALL';
  state.verdictFilter = v.verdict ?? 'all';
  state.priceMin = v.priceMin ?? null; state.priceMax = v.priceMax ?? null;
  state.ageMin   = v.ageMin ?? null;   state.ageMax   = v.ageMax ?? null;
  state.sortKey  = v.sort ?? 'score';
  state.searchTerm = v.search ?? '';
  state.boardShowAll = false;
  if (v.lens) state.boardLens = v.lens;
  reflectFilterControls();
  // A view carrying an advanced facet opens the disclosure so it isn't hidden.
  if (state.activeSet !== 'ALL' || state.priceMin != null || state.priceMax != null || state.ageMin != null || state.ageMax != null)
    setMoreFilters(true);
  applyBoardLens();    // the lens may have changed
  applyTypeFilter();   // re-scope, refresh counts, re-render every view
}

// Leading + trailing debounce: run immediately when idle (so a first keystroke
// feels instant), then coalesce a burst of keystrokes into one trailing call.
// renderBoard() reads state.searchTerm (set synchronously by the search box), so
// every invocation — leading or trailing — uses the latest query, no stale args.
function debounce(fn, delay) {
  let timer = null, last = 0;
  return (...args) => {
    const now = Date.now();
    clearTimeout(timer);
    if (now - last >= delay) { last = now; fn(...args); }
    else timer = setTimeout(() => { last = Date.now(); fn(...args); }, delay);
  };
}

// The filter controls: the Type pills and Era (the two catalogue-wide scope
// axes), the board's search + verdict, the advanced facets, saved views and the
// age threshold. Wired once at start-up (app.js).
export function wireFilters() {
  // Board type pills (BOX/ETB/BUNDLE) are now the global type filter: scoped to
  // #type-filters so they don't collide with the comparison views' own mode
  // pills, and they re-render every analytical view — not just the board table.
  document.querySelectorAll('#type-filters .pill').forEach(pill => {
    pill.addEventListener('click', () => {
      document.querySelectorAll('#type-filters .pill').forEach(p => {
        p.classList.remove('active');
        p.setAttribute('aria-pressed', 'false');
      });
      pill.classList.add('active');
      pill.setAttribute('aria-pressed', 'true');
      state.activeType = pill.dataset.type;
      applyTypeFilter();
    });
  });

  // Era scope filter — a second global scoping axis beside the Type pills. Like
  // applyTypeFilter, it re-renders every view that reads visibleProducts().
  document.getElementById('era-filter').addEventListener('change', e => {
    state.activeEra = e.target.value;
    applyTypeFilter();
  });

  // Debounce the board's per-keystroke tree rebuild: updateTable() is O(N) and, as
  // the catalogue grows, re-running it on every character is the board's worst hot
  // path (measured ~50–92 ms/keystroke at 200–400 products — see ROADMAP scale
  // work). updateFilterChrome() stays synchronous — it's cheap and keeps the Reset
  // control in step with what's typed.
  const debouncedRenderBoard = debounce(renderBoard, 160);
  document.getElementById('board-search').addEventListener('input', e => {
    state.searchTerm = e.target.value;
    updateFilterChrome();       // cheap, immediate: reset-control visibility
    debouncedRenderBoard();     // expensive tree rebuild — debounced
  });

  document.getElementById('verdict-filter').addEventListener('change', e => {
    state.verdictFilter = e.target.value;
    updateFilterChrome();
    updateTable();
  });

  // ── Advanced facets ──────────────────────────────────────────
  document.getElementById('more-filters-btn').addEventListener('click', () => setMoreFilters(!state.showMoreFilters));

  document.getElementById('set-filter').addEventListener('change', e => {
    state.activeSet = e.target.value;
    applyTypeFilter();
  });

  // Price / age range inputs — canonical € / years, an open end when blank. Each
  // re-scopes every view (like the other facets) via applyTypeFilter.
  ['price-min', 'price-max', 'age-min', 'age-max'].forEach(id => {
    document.getElementById(id).addEventListener('input', () => {
      state.priceMin = readRange('price-min'); state.priceMax = readRange('price-max');
      state.ageMin   = readRange('age-min');   state.ageMax   = readRange('age-max');
      applyTypeFilter();
    });
  });

  document.getElementById('reset-filters').addEventListener('click', resetFilters);

  // ── Saved views ──────────────────────────────────────────────
  document.getElementById('saved-views').addEventListener('change', e => {
    const v = loadSavedViews().find(x => x.name === e.target.value);
    if (v) applyView(v);
    e.target.value = '';   // the picker is an action, not a persistent selection
  });
  document.getElementById('save-view').addEventListener('click', () => {
    const input = document.getElementById('view-name');
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    const views = loadSavedViews().filter(v => v.name !== name);   // replace a same-named view
    views.push(captureView(name));
    persistSavedViews(views);
    renderSavedViews();
    input.value = '';
  });
  document.getElementById('delete-view').addEventListener('click', () => {
    const sel = document.getElementById('saved-views');
    const name = sel.value;
    if (!name) return;
    persistSavedViews(loadSavedViews().filter(v => v.name !== name));
    renderSavedViews();
  });

  document.getElementById('age-threshold-slider').addEventListener('input', e => {
    state.ageThreshold = parseFloat(e.target.value);
    document.getElementById('age-threshold-display').textContent = state.ageThreshold.toFixed(1);
    recomputeScores(state.products, state.ageThreshold);
    updateKPIs();
    renderBoard();
  });
}
