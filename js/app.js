// The entry module index.html loads, and the only one that runs anything as it
// loads: start-up (INIT — wire every control, then the first render), the data
// load (tryAutoLoad / boot) and the path every loader takes (applyNewData → the
// render list). It also keeps the few helpers the whole app shares: the analysis
// pool, the age fit, the data-source banner and the status line.
//
// Every other module only declares. Features import from here and from each
// other, and this file imports them back; the cycles are harmless because a
// function declaration is usable as soon as the module graph links, and nothing
// calls another module while loading. The scoring math is metrics.js (pure and
// unit-tested, shared with the tests); all mutable state is js/core/state.js.
import { resolveBoosters, typeCategory, recomputeScores, linearFit, fairPrice, FAIR_PRICE_MIN_R2, verdict, sellSignal } from '../metrics.js';
import { initRangePills } from './charts/time-axis.js';
import { CURRENCY_META, fetchFxRates } from './core/fx.js';
import { wireOverlays } from './core/overlays.js';
import { COLOR } from './core/palette.js';
import { state } from './core/state.js';
import { updateLastUpdated, wireDataEntry } from './entry/data-entry.js';
import { renderAlerts, wireAlerts } from './portfolio/alerts.js';
import { renderPortfolio, wireHoldings } from './portfolio/holdings.js';
import { wireLedger } from './portfolio/ledger.js';
import { wireValueChart } from './portfolio/value-chart.js';
import { openPasswordRecovery, setAuthedUI, showAuthOverlay, wireAuthControls } from './cloud/auth.js';
import { initErrorReporting, reportClientError } from './cloud/beacons.js';
import { SB_CFG, SB_ENABLED, loadSupabaseSdk } from './cloud/client.js';
import { loadDemo } from './cloud/demo.js';
import { loadFromSupabase } from './cloud/load.js';
import { persistCurrency } from './cloud/save.js';
import { setLogoKey } from './core/sets.js';
import { renderDrill, wireDrill } from './drill/drill.js';
import { initScenario, wireScenario } from './drill/scenario.js';
import { applyBoardLens, renderBoard, wireBoard } from './analysis/board.js';
import { populateEraFilter, refreshFacetCounts, renderSavedViews, wireFilters } from './analysis/filters.js';
import { computeMomentum, wireLenses } from './analysis/lenses.js';
import { renderOverview, updateKPIs, wireOverview } from './analysis/overview.js';
import { pruneSelection, renderSelectionBar, wireSelection } from './analysis/selection.js';
import { cmpHist, cmpSvb, rebuildSvbDivisor } from './charts/compare.js';
import { renderMarketIndex, wireMarketIndex } from './charts/market-index.js';
import { renderScatterChart } from './charts/scatter.js';
import { wireChartZoom } from './charts/zoom.js';
import { parseXlsx } from './data/xlsx.js';
import { initSectionDescriptions } from './ui/explainers.js';
import { wireTabs } from './ui/tabs.js';
import { wireInfoDialogs } from './ui/dialogs.js';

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

// ============================================================
// FAIR PRICE — the age-fit line, inverted to euros per product
// ============================================================
// Fit SV/Booster against age across all products, then stamp each product with
// its fair price (what its set value would cost at the age-expected SV/Booster)
// and the signed gap of the live price vs that fair price. Threshold-independent
// — svPerBooster and age don't move with the age slider — so the render list runs
// it once per data load, right after recomputeScores() and before any view. Reads: products[].age/svPerBooster/setVal/boosters/price.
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
// RE-RENDERS — after a filter or currency change
// ============================================================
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

  // Load URLs from file, then preserve any in-session edits not in the file
  if (newLinks) {
    Object.keys(state.productUrls).forEach(k => delete state.productUrls[k]);
    Object.entries(newLinks).forEach(([k, v]) => state.productUrls[k] = v);
  } else {
    Object.keys(state.productUrls).forEach(k => { if (!newProducts.find(p => p.name === k)) delete state.productUrls[k]; });
  }
  state.scenarioProduct = state.products[0]?.name || '';

  renderAll();
}

// ============================================================
// THE RENDER LIST — every view that reads the data, in render order
// ============================================================
// Start-up and applyNewData() both run it, so a view added here renders on first
// load and after every data load. The scores and the age fit come first: every
// view below reads them.
function renderAll() {
  rebuildSvbDivisor();
  recomputeScores(state.products, state.ageThreshold);
  recomputeFit();              // age-fit line + per-product fair price (threshold-independent)
  populateEraFilter();         // the Era + Set dropdowns (keeps a still-valid selection) and every facet count
  pruneSelection();            // drop selected products no longer in the data
  updateKPIs();
  // Count sealed products only — loose packs are reference data, not ranked.
  document.getElementById('kpi-total').textContent = analysisProducts().length;
  renderMarketIndex();         // whole market: not in the filter / currency re-renders
  renderOverview();
  applyBoardLens();            // the active board lens (the lens persists across reloads)
  cmpHist.refresh();
  renderScatterChart();
  cmpSvb.refresh();
  renderSelectionBar();
  initScenario();
  renderPortfolio();
  renderAlerts();
  // Header "last updated" reflects the newest snapshot date (data freshness),
  // not when the page happened to load.
  updateLastUpdated();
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

// ============================================================
// INIT — wire every control, then the first render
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

// Wire every control once, section by section down the page. A wire…() only adds
// listeners and registers its dialogs and range pills; nothing renders yet.
wireOverlays();        // Escape, the focus trap and the backdrop click, for every dialog
wireTabs();
wireInfoDialogs();
wireMarketIndex();
wireFilters();
wireOverview();
wireBoard();
wireLenses();
wireSelection();
cmpHist.wire();
cmpSvb.wire();
wireChartZoom();
wireDrill();
wireScenario();
wireValueChart();
wireHoldings();
wireLedger();
wireAlerts();
wireDataEntry();
// The global display-currency picker: switch the unit every price on the page is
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

// First render, of the sample data until a loader replaces it.
populateCurrencySelect();
renderSavedViews();          // list any saved filter combos (localStorage)
renderAll();
renderDataSourceBanner();    // honest from the first frame: this is sample data
initSectionDescriptions();   // static markup — runs once, not on data reload
initRangePills();            // the 7D…All pills on every time-series chart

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
// BOOT — choose data source based on whether Supabase is configured
// ============================================================
// The cloud side (js/cloud/*.js) is active only when window.SUPABASE_CONFIG.url
// and .anonKey are both set. When inactive, none of it runs and the app behaves
// exactly as the plain static/xlsx version. Security lives in the database's
// Row-Level Security policies (see supabase/schema.sql), not here.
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