// The application script — the entry module index.html loads. It was the page's
// inline <script type="module"> until the index.html split (IMPLEMENTATION.md
// item 17), and the features are moving out of it into their own modules.
// The scoring/derivation math lives in metrics.js as pure, unit-tested
// functions so the browser and the tests share one source of truth. Top-level
// declarations here are module-scoped (not globals), which nothing else on the
// page relies on — the inline handlers and the reveal script use only the DOM.
import { resolveBoosters, typeCategory, recomputeScores, linearFit, fairPrice, FAIR_PRICE_MIN_R2, verdict, sellSignal } from '../metrics.js';
import { initRangePills, registerRangeTarget } from './charts/time-axis.js';
import { CURRENCY_META, fetchFxRates } from './core/fx.js';
import { closeOverlay, dismissTopOverlay, focusablesIn, openOverlay, registerOverlayCloser, topOverlay } from './core/overlays.js';
import { COLOR } from './core/palette.js';
import { state } from './core/state.js';
import { confirmIfIncomplete, confirmSuspiciousEntries, exportXlsx, focusNextEmpty, prefillFromLast, renderEntryTable, updateLastUpdated } from './entry/data-entry.js';
import { addOrUpdateAlert, renderAlerts } from './portfolio/alerts.js';
import { commitHolding, exitPortfolioEdit, renderPortfolio } from './portfolio/holdings.js';
import { exportLedgerCsv } from './portfolio/ledger.js';
import { portfolioValueChart } from './portfolio/value-chart.js';
import { openPasswordRecovery, setAuthedUI, showAuthOverlay, wireAuthControls } from './cloud/auth.js';
import { initErrorReporting, reportClientError } from './cloud/beacons.js';
import { SB_CFG, SB_ENABLED, loadSupabaseSdk } from './cloud/client.js';
import { loadDemo } from './cloud/demo.js';
import { loadFromSupabase } from './cloud/load.js';
import { persistCurrency } from './cloud/save.js';
import { setLogoKey } from './core/sets.js';
import { closeDrill, drillPriceChart, drillSvbChart, renderDrill } from './drill/drill.js';
import { initScenario, updateScenario } from './drill/scenario.js';
import { applyBoardLens, renderBoard, updateTable } from './analysis/board.js';
import { applyView, captureView, loadSavedViews, persistSavedViews, populateEraFilter, readRange, refreshFacetCounts, renderSavedViews, resetFilters, setMoreFilters, updateFilterChrome } from './analysis/filters.js';
import { computeMomentum, renderBoardLensChart } from './analysis/lenses.js';
import { renderOverview, updateKPIs } from './analysis/overview.js';
import { clearSelection, pruneSelection, renderSelectionBar, toggleSelection } from './analysis/selection.js';
import { cmpHist, cmpSvb, svbDivisor } from './charts/compare.js';
import { renderScatterChart } from './charts/scatter.js';
import { ZOOM_PORTRAIT_MQ, closeChartZoom, openChartZoom, rebuildZoomChart, zoomChart, zoomNativeLandscape } from './charts/zoom.js';
import { parseXlsx } from './data/xlsx.js';
import { initSectionDescriptions } from './ui/explainers.js';
import { activateTab, tabButtons } from './ui/tabs.js';

// ============================================================
// DATA & STATE
// ============================================================
// The sample dataset is js/core/sample-data.js. Every piece of mutable app state
// is one object in js/core/state.js, read and written as `state.x`.

// Helpers: formatters are js/core/format.js, colours js/core/palette.js.

// Loose booster packs (type PACK, one per set) are tracked as products so their
// price and history round-trip through the same load/save path as everything
// else — but they are deliberately kept OUT of the analysis. A single loose pack
// carries no sealed-box premium, so on SV/Booster it beats every box and would
// always rank first ("always the recommended purchase"). They are reference data
// only, surfaced as the drill-down's "Loose pack price" (see loosePackFor). Every
// analytical pool (board, KPIs, charts, age-fit, top picks, alerts, demo) derives
// from this helper, so a pack can never leak into a ranking or chart.
export function analysisProducts() {
  return state.products.filter(p => typeCategory(p.type) !== 'PACK');
}

// The loose single-pack reference price for a sealed product: the PACK-type
// product of the same set (matched by set key — the SKU suffix stripped, the same
// keying the set logo uses, so twin sets sharing a release date stay distinct),
// at its latest tracked price. Lets the drill-down show the sealed-vs-loose
// premium without the pack ever ranking as a purchase. Returns { price, name } or
// null (no matching pack, or it has no usable price yet).
export function loosePackFor(p) {
  if (!p || typeCategory(p.type) === 'PACK') return null;
  const key = setLogoKey(p.name);
  const pack = state.products.find(q => typeCategory(q.type) === 'PACK' && setLogoKey(q.name) === key);
  return pack && pack.price != null ? { price: pack.price, name: pack.name } : null;
}

// ── Date formatting helpers (ISO 8601: YYYY-MM-DD) ───────────
export function formatISO(d) {
  // Accepts: Date object, ISO string, DD-MM-YYYY string, or anything Date can parse
  if (d == null) return '';
  if (d instanceof Date) {
    const yy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2,'0');
    const dd = String(d.getDate()).padStart(2,'0');
    return `${yy}-${mm}-${dd}`;
  }
  const s = String(d).trim();
  // Already YYYY-MM-DD (or longer ISO)
  const iso = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (iso) return iso[1];
  // Legacy DD-MM-YYYY
  const dmy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(s);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  // Anything else parseable
  const dt = new Date(s);
  if (!isNaN(dt.getTime())) return formatISO(dt);
  return s; // give up — return as-is
}

// calcAgeWeight() and recomputeScores() now live in metrics.js (imported
// above). recomputeScores(products, ageThreshold) is called with this script's
// live state before the first render in both INIT and applyNewData().

// ============================================================
// FAIR PRICE — the age-fit line, inverted to euros per product
// ============================================================
// Fit SV/Booster against age across all products, then stamp each product with
// its fair price (what its set value would cost at the age-expected SV/Booster)
// and the signed gap of the live price vs that fair price. Threshold-independent
// — svPerBooster and age don't move with the age slider — so this runs once per
// data load (INIT and applyNewData), before the first render, alongside
// recomputeScores(). Reads: products[].age/svPerBooster/setVal/boosters/price.
function recomputeFit() {
  // Fit over sealed products only — a loose pack's SV/Booster is an order of
  // magnitude higher (no box premium) and would wreck the age fit. Packs are
  // reference data, so they get no fair price / verdict stamped either.
  const pool = analysisProducts();
  state.ageFit = linearFit(pool.map(p => ({ x: p.age, y: p.svPerBooster })));
  pool.forEach(p => {
    // The workbook path stamps p.boosters via deriveProducts(); the hardcoded
    // fallback array omits it. resolveBoosters honours a per-product `packs`
    // override (variable-pack COLLECTION) and falls back to the type default, so
    // fair price works identically across both data sources.
    if (p.boosters == null) p.boosters = resolveBoosters(p);
    const fp = fairPrice(p, state.ageFit);
    p.fairPrice = fp ? parseFloat(fp.fair.toFixed(0)) : null;
    p.fairGap   = fp && fp.gapPct != null ? parseFloat(fp.gapPct.toFixed(0)) : null;
    // Board verdict: synthesise the fair-price gap with drawdown and set-value
    // trend from the tracked history (computeMomentum reads historicalData).
    const m = computeMomentum(p.name);
    // Sell-side inputs, stashed on the product so the sell shortlist can rank by
    // sellStrength() without recomputing momentum in a sort comparator. runUp is
    // the un-backed run-up flag (price rose, set value didn't follow); change30d
    // is its magnitude over the trailing 30 days.
    p.runUp     = sellSignal(state.historicalData[p.name]);
    p.change30d = m ? m.change30d : null;
    p.verdict = verdict({
      fairGap:     p.fairGap,
      drawdown:    m ? m.drawdown : null,
      svTrend:     m ? m.svSinceFirst : null,
      fairTrusted: fairPriceTrusted(),
      runUp:       p.runUp,
    });
  });
}

// Is the current fit tight enough to trust the fair price? Drives the greyed,
// low-confidence rendering when it isn't.
export function fairPriceTrusted() {
  return !!state.ageFit && state.ageFit.r2 >= FAIR_PRICE_MIN_R2;
}

// ============================================================
// ANALYSIS — the views are analysis/*.js and charts/*.js
// ============================================================
// Range pills: the chart(s) each key re-windows (charts/time-axis.js).
registerRangeTarget('hist',      { charts: () => [cmpHist.getChart()] });
registerRangeTarget('svb',       { charts: () => [cmpSvb.getChart()] });
registerRangeTarget('portfolio', { charts: () => [portfolioValueChart] });
registerRangeTarget('drill',     { charts: () => [drillPriceChart, drillSvbChart] });
registerRangeTarget('zoom',      { rebuild: () => rebuildZoomChart() });

// The SV/Booster chart's per-product divisor, from the starting dataset
// (charts/compare.js; refreshed on every data load).
state.products.forEach(p => {
  if (p.setVal && p.svPerBooster) svbDivisor[p.name] = p.setVal / p.svPerBooster;
});

// ============================================================
// EVENT LISTENERS
// ============================================================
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

// The "Where to start" lens toggle (Safe / Deal / Value) re-ranks the lead
// shortlist without touching anything else. syncLensPills() reflects the
// effective lens (Deal falls back to Safe on a weak fit).
document.querySelectorAll('#start-lens .pill').forEach(pill => {
  pill.addEventListener('click', () => {
    state.startLens = pill.dataset.lens;
    renderOverview();
  });
});

// The board's Value / Relative / Momentum lens toggle — swaps which table is
// shown and re-renders it (applyBoardLens), leaving the Type filter and search
// in place across lenses.
document.querySelectorAll('#board-lens .pill').forEach(pill => {
  pill.addEventListener('click', () => {
    state.boardLens = pill.dataset.lens;
    applyBoardLens();
  });
});

// The comparison chart's Sets ⇄ Products toggle (Relative / Momentum lenses).
document.querySelectorAll('#board-chart-mode .pill').forEach(pill => {
  pill.addEventListener('click', () => {
    state.boardChartMode = pill.dataset.mode;
    document.querySelectorAll('#board-chart-mode .pill').forEach(p => {
      const on = p.dataset.mode === state.boardChartMode;
      p.classList.toggle('active', on);
      p.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    renderBoardLensChart();
  });
});

// Re-render everything the global type filter scopes: the board plus the
// analytical charts/tables and the comparison views.
export function applyTypeFilter() {
  refreshFacetCounts();     // live match counts follow every facet change
  renderOverview();
  renderBoard();            // the active board lens (Value / Relative / Momentum)
  renderScatterChart();
  cmpHist.refresh();
  cmpSvb.refresh();
}

// Re-render every view that shows a money figure, after a display-currency
// switch. Deliberately excludes the ratio-only views (the SV/Booster scatter and
// trend, Relative Value) — a currency change can't move a ratio of two € amounts,
// so re-rendering them would be wasted work. Re-renders an open drill-down too
// (harmless: the picker is in the header, unreachable while the modal traps focus).
function renderCurrencySensitive() {
  renderOverview();
  renderBoard();            // the active board lens (Value & Momentum show money; Relative is ratio-only)
  cmpHist.refresh();
  renderPortfolio();
  renderAlerts();
  if (state.drillProduct) renderDrill();
}

document.getElementById('sort-select').addEventListener('change', e => {
  state.sortKey = e.target.value;
  updateTable();
});

// Era scope filter — a second global scoping axis beside the Type pills. Like
// applyTypeFilter, it re-renders every view that reads visibleProducts().
document.getElementById('era-filter').addEventListener('change', e => {
  state.activeEra = e.target.value;
  applyTypeFilter();
});

// Cross-filter: a board-row checkbox toggles its product in the shared selection
// that drives every chart. Delegated (one document listener) so it survives every
// board re-render across all three lenses.
document.addEventListener('change', e => {
  const cb = e.target.closest('.sel-check');
  if (!cb) return;
  toggleSelection(cb.dataset.name, cb.checked);
});
document.getElementById('clear-selection').addEventListener('click', clearSelection);

// Leading + trailing debounce: run immediately when idle (so a first keystroke
// feels instant), then coalesce a burst of keystrokes into one trailing call.
// renderBoard() reads the module-level searchTerm (set synchronously below), so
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

// ============================================================
// APPLY NEW DATA — the one path every loader takes
// ============================================================
// (The workbook reader is data/xlsx.js; the cloud loader cloud/load.js.)
export function applyNewData({ newProducts, newHistoricalData, newHistDates, newLinks }) {
  // Replace global data arrays
  state.products.length = 0;
  newProducts.forEach(p => state.products.push(p));

  Object.keys(state.historicalData).forEach(k => delete state.historicalData[k]);
  Object.entries(newHistoricalData).forEach(([k,v]) => state.historicalData[k] = v);

  state.histDates.length = 0;
  newHistDates.forEach(d => state.histDates.push(d));

  // Rebuild svbDivisor
  Object.keys(svbDivisor).forEach(k => delete svbDivisor[k]);
  state.products.forEach(p => {
    if (p.setVal && p.svPerBooster) svbDivisor[p.name] = p.setVal / p.svPerBooster;
  });

  // Load URLs from file, then preserve any in-session edits not in the file
  if (newLinks) {
    Object.keys(state.productUrls).forEach(k => delete state.productUrls[k]);
    Object.entries(newLinks).forEach(([k, v]) => state.productUrls[k] = v);
  } else {
    Object.keys(state.productUrls).forEach(k => { if (!newProducts.find(p => p.name === k)) delete state.productUrls[k]; });
  }
  state.scenarioProduct = state.products[0]?.name || '';

  // Re-render everything
  recomputeScores(state.products, state.ageThreshold); // apply the current age threshold to freshly loaded data
  recomputeFit();                          // age-fit line + per-product fair price (threshold-independent)
  populateEraFilter();                     // refresh the Era scope dropdown (keeps a still-valid selection)
  pruneSelection();                        // drop selected products no longer in the data
  updateKPIs();
  renderOverview();
  applyBoardLens();   // re-render the active board lens (lens state persists across reloads)
  cmpHist.refresh();
  renderScatterChart();
  cmpSvb.refresh();
  initScenario();

  renderPortfolio();
  renderAlerts();

  // Header "last updated" reflects the newest snapshot date (data freshness),
  // not when the page happened to load.
  updateLastUpdated();
  // Count sealed products only — loose packs are reference data, not ranked.
  document.getElementById('kpi-total').textContent = analysisProducts().length;
}

// ============================================================
// WHERE THE NUMBERS CAME FROM
// ============================================================

export function setDataSource(source, why) {
  state.dataSource = source;
  if (why != null) state.dataSourceWhy = why;
  renderDataSourceBanner();
}

function renderDataSourceBanner() {
  const el = document.getElementById('data-source-banner');
  if (!el) return;
  if (state.dataSource !== 'sample') { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  el.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-info"/></svg>`
    + `<span><strong>Sample data.</strong> These are example numbers, not tracked prices —`
    + ` nothing here reflects the real market. <span class="why">${state.dataSourceWhy}</span></span>`;
}

// Inline save/load status line. Each tab owns its own element (a pill on one
// pane isn't visible from another), so the caller names the target:
// 'analysis-status', 'portfolio-status', or 'entry-status' (the Data Entry
// footer — where Save to cloud / Resolve ids / Sync catalog report, so the
// admin sees the result on the tab they clicked from).
export function setStatus(elId, msg, isError) {
  const el = document.getElementById(elId);
  if (!el) return;   // the Portfolio pill only exists when signed in
  // Reveal before writing: the pill carries role="status", and a display:none
  // element isn't in the accessibility tree, so a live region that is still
  // hidden when its text lands announces nothing.
  el.className = 'status-pill ' + (isError ? 'err' : 'ok');
  el.style.display = 'inline-block';
  el.textContent = msg;
}

// ============================================================
// DISPLAY CURRENCY PICKER
// ============================================================
// Populate the global display-currency picker with € plus any currencies we
// have a live rate for (falls back to €-only if the FX fetch failed).
export function populateCurrencySelect() {
  const sel = document.getElementById('display-currency');
  if (!sel) return;
  if (!CURRENCY_META[state.displayCurrency]) state.displayCurrency = 'EUR';
  // € plus any currency we have a rate for — and always the active one, so a
  // saved currency stays selected even if the FX fetch hasn't resolved yet.
  const avail = Object.keys(CURRENCY_META).filter(c =>
    c === 'EUR' || c === state.displayCurrency || state.fxRates[c] != null);
  sel.innerHTML = '';
  avail.forEach(c => {
    const meta = CURRENCY_META[c];
    const opt = document.createElement('option');
    opt.value = c;
    // Symbol only (€ / $ / £ / kr) — the compact header picker shows just the
    // active symbol; the select's aria-label carries the meaning for AT.
    opt.textContent = (meta.symbol || meta.suffix.trim());
    sel.appendChild(opt);
  });
  sel.value = state.displayCurrency;

  // Say why the picker is €-only, rather than letting a failed network call
  // look like a feature that was never built.
  const note = document.getElementById('fx-note');
  if (note) {
    const degraded = state.fxError && avail.length === 1;
    note.textContent = degraded ? 'live rates unavailable — € only' : '';
    note.title = degraded ? state.fxError : '';
    note.style.display = degraded ? '' : 'none';
  }
}

// True on a phone-width viewport (the Portfolio value chart drops its axes there).
export function isNarrowViewport() { return window.matchMedia('(max-width: 680px)').matches; }

// Portfolio editor wiring (the Portfolio tab itself is portfolio/*.js).
document.getElementById('portfolio-add-btn').addEventListener('click', commitHolding);
document.getElementById('portfolio-cancel-btn').addEventListener('click', exitPortfolioEdit);
document.getElementById('ledger-csv-btn').addEventListener('click', exportLedgerCsv);

// ============================================================
// PRICE ALERTS (signed-in only)
// ============================================================
// The alerts themselves are portfolio/alerts.js; this is the editor wiring.
document.getElementById('alert-add-btn').addEventListener('click', addOrUpdateAlert);
document.getElementById('alert-type').addEventListener('change', e => {
  const fair = e.target.value === 'fair';
  const inp = document.getElementById('alert-target');
  inp.placeholder = fair ? '% below fair, e.g. 10' : 'Buy below € / unit';
  inp.step = fair ? '1' : '0.01';
  inp.max  = fair ? '90' : '';
});

// ============================================================
// MODAL DIALOGS — focus management (WCAG 2.4.3, 4.1.2)
// ============================================================
// open/close, focus return and the closer registry are js/core/overlays.js.
registerOverlayCloser('drill-modal', () => closeDrill());
registerOverlayCloser('chart-zoom-modal', () => closeChartZoom());

// ── Enlarged-chart wiring (the view itself is charts/zoom.js) ──
// Leaving native fullscreen (the Android back gesture) closes the view with it.
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && zoomNativeLandscape) closeChartZoom();
});
// Turning the phone while the view is open flips between the rotated and the
// plain layout — rebuild so pinch/pan follow.
ZOOM_PORTRAIT_MQ.addEventListener('change', () => { if (zoomChart) rebuildZoomChart(); });

document.querySelectorAll('.chart-expand-btn').forEach(btn => {
  btn.addEventListener('click', () => openChartZoom(btn.dataset.chart));
});
document.getElementById('chart-zoom-close').addEventListener('click', closeChartZoom);
document.getElementById('chart-zoom-reset').addEventListener('click', () => { if (zoomChart) zoomChart.resetZoom(); });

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

// Welcome cards: the title is the keyboard/screen-reader affordance for a card
// that navigates. stopPropagation so the card's own click doesn't fire twice.
document.querySelectorAll('.card-title').forEach(btn => {
  btn.addEventListener('click', e => {
    e.stopPropagation();
    document.querySelector(`.tab-bar .tab-btn[data-tab="${btn.dataset.goto}"]`)?.click();
  });
});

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

// ── Product drill-down close wiring ── (the what-if is drill/scenario.js)
// Backdrop click and Escape are handled centrally by the modal-dialog block
// above (which also restores focus to the board row that opened this).
document.getElementById('drill-close').addEventListener('click', closeDrill);

// ============================================================
// TAB SWITCHING
// ============================================================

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

// ============================================================
// DATA ENTRY TAB
// ============================================================
// The grid, its advisory strips and the .xlsx export are entry/data-entry.js;
// the wiring below stays here until each feature gets its own init (phase 4).

// Guard: a focused <input type="number"> steps its value on mouse-wheel scroll
// (and would fire 'input', writing to entryData). Scrolling the page with the
// cursor over a focused price cell once silently set it to 0.01 — one step from
// empty — and that reached the DB. Blur on wheel so scrolling never edits a
// number field; the value is only ever changed by typing or paste. One global
// capture-phase listener covers every number input (entry, alerts, portfolio).
document.addEventListener('wheel', e => {
  const el = e.target;
  if (el instanceof HTMLInputElement && el.type === 'number' && document.activeElement === el) {
    e.preventDefault(); // stop this tick from stepping the value…
    el.blur();          // …and drop focus so further scrolling is safe
  }
}, { passive: false });

// ── Add new product ──────────────────────────────────────────
document.getElementById('add-product-btn').addEventListener('click', () => {
  const name    = document.getElementById('new-product-name').value.trim();
  const type    = document.getElementById('new-product-type').value;
  const release = document.getElementById('new-product-release').value;
  const price   = parseFloat(document.getElementById('new-product-price').value);
  const sv      = parseFloat(document.getElementById('new-product-sv').value);
  const packsRaw = document.getElementById('new-product-packs').value.trim();
  const packs    = packsRaw === '' ? null : parseInt(packsRaw, 10);
  const errEl   = document.getElementById('add-product-error');

  // Validate
  const errs = [];
  if (!name)                           errs.push('Product name is required.');
  if (state.products.find(p => p.name === name) || state.pendingProducts.find(p => p.name === name))
                                        errs.push('A product with this name already exists.');
  if (!release)                        errs.push('Release date is required.');
  if (isNaN(price) || price <= 0)      errs.push('Price must be a positive number.');
  if (isNaN(sv)    || sv < 0)          errs.push('Set Value must be a non-negative number.');
  if (packsRaw !== '' && (!Number.isInteger(packs) || packs < 1))
                                        errs.push('Packs must be a whole number ≥ 1.');
  // A COLLECTION has no fixed pack count, so it needs one entered.
  if (type === 'COLLECTION' && packs == null)
                                        errs.push('A COLLECTION needs a pack count (Packs).');

  if (errs.length) {
    errEl.textContent = errs.join(' ');
    errEl.style.display = 'block';
    return;
  }
  errEl.style.display = 'none';

  // Add to pending
  state.pendingProducts.push({ name, type, release, ...(packs != null ? { packs } : {}) });
  if (packs != null) state.productPacks[name] = packs;

  // Pre-fill entry data with the initial price/sv
  state.entryData[name] = { price, setVal: sv };

  // Store URL if provided
  const urlVal = document.getElementById('new-product-url').value.trim();
  if (urlVal) state.productUrls[name] = urlVal;

  // Store Cardmarket product id if provided
  const cmidVal = document.getElementById('new-product-cmid').value.trim();
  if (cmidVal) state.productCmIds[name] = parseInt(cmidVal, 10);

  // Store Cardmarket expansion id if provided
  const expidVal = document.getElementById('new-product-expid').value.trim();
  if (expidVal) state.productExpIds[name] = parseInt(expidVal, 10);

  // Clear form
  document.getElementById('new-product-name').value  = '';
  document.getElementById('new-product-price').value = '';
  document.getElementById('new-product-sv').value    = '';
  document.getElementById('new-product-url').value   = '';
  document.getElementById('new-product-cmid').value  = '';
  document.getElementById('new-product-expid').value = '';
  document.getElementById('new-product-packs').value = '';

  renderEntryTable();
});

// Data Entry quick-tools (static markup, wired once).
document.getElementById('entry-prefill-btn').addEventListener('click', prefillFromLast);
document.getElementById('entry-next-empty-btn').addEventListener('click', focusNextEmpty);

// ── Export .xlsx ─────────────────────────────────────────────
document.getElementById('export-xlsx-btn').addEventListener('click', () => {
  if (confirmSuspiciousEntries('Export') && confirmIfIncomplete('Export')) exportXlsx();
});

// ============================================================
// INIT
// ============================================================
// Guard: the app depends on Chart.js and SheetJS loading from their CDNs.
// If a network/CDN failure or blocker left them undefined, show a clear
// message instead of a silently broken page, then stop initialising.
if (typeof Chart === 'undefined' || typeof XLSX === 'undefined') {
  var missingLibs = [];
  if (typeof Chart === 'undefined') missingLibs.push('Chart.js');
  if (typeof XLSX === 'undefined') missingLibs.push('SheetJS (xlsx)');
  document.body.insertAdjacentHTML('afterbegin',
    '<div role="alert" style="position:fixed;inset:0;z-index:9999;display:flex;' +
    'align-items:center;justify-content:center;padding:24px;background:var(--bg);' +
    'color:var(--text);font-family:sans-serif;text-align:center;">' +
    '<div style="max-width:32rem;"><h1 style="color:#f4c651;font-size: var(--display-md);margin-bottom:12px;">' +
    'Couldn’t load a required library</h1><p style="line-height:1.6;color:var(--muted);">' +
    'This dashboard needs ' + missingLibs.join(' and ') + ', which load from a CDN. ' +
    'The request was blocked or failed — check your connection or any ad/script blocker, then reload.' +
    '</p></div></div>');
  throw new Error('Required libraries failed to load: ' + missingLibs.join(', '));
}

Chart.defaults.color = COLOR.axis;
Chart.defaults.borderColor = 'rgba(255,255,255,0.06)';

recomputeScores(state.products, state.ageThreshold); // apply the default age threshold to the initial data
recomputeFit();                          // age-fit line + per-product fair price (threshold-independent)
populateEraFilter();                     // fill Era + Set dropdowns and every facet count
renderSavedViews();                      // list any saved filter combos (localStorage)
updateKPIs();
renderOverview();
applyBoardLens();   // shows + renders the active board lens (Value by default)
cmpHist.init();
renderScatterChart();
cmpSvb.init();
renderSelectionBar();
initScenario();
populateCurrencySelect();
renderPortfolio();
renderAlerts();
updateLastUpdated();
renderDataSourceBanner();    // honest from the first frame: this is sample data
initSectionDescriptions();   // static markup — runs once, not on data reload
initRangePills();            // the 7D…All pills on every time-series chart
document.getElementById('sv-slider').addEventListener('input', updateScenario);
document.getElementById('price-slider').addEventListener('input', updateScenario);
document.getElementById('scenario-reset').addEventListener('click', initScenario);
// Global display-currency picker: switch the unit every price on the page is
// shown in, then persist the choice. Re-renders every money-bearing view (not
// just the portfolio) — the ratio metrics (SV/Booster, Wtd. Score) are unchanged
// by a currency switch, so their charts/tables are left alone.
document.getElementById('display-currency').addEventListener('change', e => {
  state.displayCurrency = e.target.value;
  renderCurrencySensitive();
  persistCurrency();
});
// Fetch live FX rates once, then reveal the extra currencies and re-render with
// real rates (the initial € view is correct meanwhile). Best-effort — a blocked
// fetch just leaves the picker on €.
fetchFxRates(reportClientError).then(() => { populateCurrencySelect(); renderCurrencySensitive(); });

// ============================================================
// AUTO-LOAD pokemon_data.xlsx FROM SAME DIRECTORY (if present)
// ============================================================
async function tryAutoLoad() {
  try {
    const res = await fetch('pokemon_data.xlsx', { cache: 'no-cache' });
    // A missing workbook used to return here silently, leaving the sample data
    // on screen looking exactly like tracked prices. Now it says so.
    if (!res.ok) throw new Error(`pokemon_data.xlsx returned HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const result = parseXlsx(buf);
    applyNewData(result);
    setDataSource('workbook');
    // Success is silent: the boot splash covered the load and its removal is the
    // "ready" signal, so a status pill here was just noise (the user's ask).
  } catch (err) {
    console.warn('Auto-load failed:', err.message);
    reportClientError({ message: 'Workbook auto-load failed: ' + (err.message || err) });
    setDataSource('sample', `The tracked workbook didn't load: ${err.message || err}`);
  } finally {
    if (window.__hideAppLoader) window.__hideAppLoader();
  }
}

// ============================================================
// SUPABASE — optional cloud sync + per-user auth
// ------------------------------------------------------------
// Active only when window.SUPABASE_CONFIG.url and .anonKey are both set.
// When inactive, none of this runs and the app behaves exactly as the plain
// static/xlsx version (tryAutoLoad + ?admin gate). Security lives in the
// database's Row-Level Security policies (see supabase/schema.sql), not here.
// ============================================================
// The code is js/cloud/*.js; boot() below wires it up.

// ============================================================
// BOOT — choose data source based on whether Supabase is configured
// ============================================================
(async function boot() {
  if (!SB_ENABLED) {
    // Plain static mode: unchanged behaviour.
    tryAutoLoad();
    return;
  }
  try {
    const sdk = await loadSupabaseSdk();
    state.sbClient = sdk.createClient(SB_CFG.url, SB_CFG.anonKey);
    initErrorReporting(); // drain early-captured errors, report new ones live
    wireAuthControls();

    // Single source of truth for auth state. Fires INITIAL_SESSION on startup
    // (driving the first load), then SIGNED_IN / SIGNED_OUT on transitions.
    // The sbLoadedUserId guard makes loading idempotent, so token refreshes
    // and window refocus (which can re-emit SIGNED_IN) never reload the data
    // and clobber unsaved Data Entry edits.
    state.sbClient.auth.onAuthStateChange((event, session) => {
      setAuthedUI(session ? session.user : null);
      // Arriving back through a recovery link: Supabase signs the user in with
      // a short-lived recovery session and fires this. Send them straight to
      // the password form — the session is only good for setting a new one.
      if (event === 'PASSWORD_RECOVERY') openPasswordRecovery();
      const uid = session ? session.user.id : null;
      if (uid && uid !== state.sbLoadedUserId) {
        state.sbLoadedUserId = uid;
        // Cover the sign-in → cloud-load transition with the boot splash, so the
        // brief `sample` state between revealing the app UI and loadFromSupabase()
        // finishing never flashes its "sample data" banner. loadFromSupabase()
        // (and every fallback path it leads to) calls __hideAppLoader() when the
        // real data is ready. Idempotent on the first load — the splash is still
        // up there, so this is a no-op.
        if (window.__showAppLoader) window.__showAppLoader();
        // A signed-in session lands on the Welcome tab — the signed-in landing
        // (the where-to-go map), which is also the markup default, so first paint
        // and post-login agree. Deliberately scoped to
        // *this* branch — a token refresh fires onAuthStateChange too, and
        // yanking the user off whatever tab they were reading would be a bug.
        // A click rather than activateTab() so the reveal-on-scroll handler,
        // which listens for clicks, replays for the pane it lands on.
        document.getElementById('tabbtn-welcome').click();
        loadFromSupabase().catch(err => {
          console.error('Cloud load failed:', err);
          reportClientError({ message: 'Cloud load failed: ' + (err.message || err), stack: err.stack });
          setStatus('analysis-status', '✕ Could not load cloud data: ' + (err.message || err), true);
          // Falls back to the workbook; if that fails too, tryAutoLoad leaves
          // the banner up rather than passing sample data off as the account's.
          setDataSource('sample', 'Your cloud data didn’t load — trying the offline workbook.');
          tryAutoLoad();
        });
      } else if (!uid) {
        // Logged out (initial load or sign-out) → show the pre-login demo.
        state.sbLoadedUserId = null;
        loadDemo();
      }
    });
  } catch (err) {
    // SDK/network failure — fall back to the static data so the app still works.
    console.error('Supabase init failed, falling back to static data:', err);
    showAuthOverlay(false);
    setStatus('analysis-status', '⚠ Cloud sync unavailable — showing local data. ' + (err.message || ''), true);
    setDataSource('sample', 'Cloud sync is unavailable — falling back to the offline workbook.');
    tryAutoLoad();
  }
})();
