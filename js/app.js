// The application script — the entry module index.html loads. It was the page's
// inline <script type="module"> until the index.html split (IMPLEMENTATION.md
// item 17), and the features are moving out of it into their own modules.
// The scoring/derivation math lives in metrics.js as pure, unit-tested
// functions so the browser and the tests share one source of truth. Top-level
// declarations here are module-scoped (not globals), which nothing else on the
// page relies on — the inline handlers and the reveal script use only the DOM.
import { boostersFromType, resolveBoosters, typeCategory, typeLabel, TYPE_CATEGORIES, PRODUCT_TYPE_CODES, recomputeScores, deriveProducts, linearFit, fairPrice, fairPriceMaxAge, fairAlertTarget, FAIR_PRICE_MIN_R2, fitConfidence, verdict, VERDICT, momentum, movingAverageSeries, trendDirection, buySignal, sellSignal, sellStrength, SELL, dataMaturity, ERAS, eraForRelease, groupStats, peerResiduals, scenarioOutcome, snapshotGaps, typeOutliers, setLabel, groupSets, groupEras, meanSeries, concentrationShares, rebalanceSuggestions, OVER_EXPOSED_SHARE, portfolioValueSeries, portfolioValueChange, realisedPnL, buildLedger } from '../metrics.js';
import { initRangePills, rangeBounds, registerRangeTarget, syncRangePills, timePoints, timeTooltipTitle, timeXScale } from './charts/time-axis.js';
import { escHtml, fmt, money, round2, safeUrl, symFmt, typeBadge, withSign } from './core/format.js';
import { CURRENCY_META, curMeta, fetchFxRates, fxRate } from './core/fx.js';
import { closeOverlay, dismissTopOverlay, focusablesIn, openOverlay, registerOverlayCloser, topOverlay } from './core/overlays.js';
import { CATEGORY_COLOR, COLOR, COMPARE_CAP, COMPARE_PALETTE, alpha, categoryColor, pnlColor, scoreColor, toneColor } from './core/palette.js';
import { state } from './core/state.js';

// ============================================================
// DATA & STATE
// ============================================================
// The sample dataset is js/core/sample-data.js. Every piece of mutable app state
// is one object in js/core/state.js, read and written as `state.x`.
const MOST_VALUABLE_N = 4;
// Concentration & Rebalance: each bucket group (set / release year / type) leads
// with its top CONC_TOP_N buckets by value and expands per-group on demand, so a
// portfolio spread across many sets/years doesn't make the section a long scroll.
const CONC_TOP_N = 4;
// The Transaction Log leads with the most recent LEDGER_TOP_N and expands to the
// full history on demand (like the Holdings "Most Valuable" and Concentration
// "top N" collapses), so a long ledger doesn't dominate the bottom of the tab.
const LEDGER_TOP_N = 5;

// Helpers: formatters are js/core/format.js, colours js/core/palette.js.

// Loose booster packs (type PACK, one per set) are tracked as products so their
// price and history round-trip through the same load/save path as everything
// else — but they are deliberately kept OUT of the analysis. A single loose pack
// carries no sealed-box premium, so on SV/Booster it beats every box and would
// always rank first ("always the recommended purchase"). They are reference data
// only, surfaced as the drill-down's "Loose pack price" (see loosePackFor). Every
// analytical pool (board, KPIs, charts, age-fit, top picks, alerts, demo) derives
// from this helper, so a pack can never leak into a ranking or chart.
function analysisProducts() {
  return state.products.filter(p => typeCategory(p.type) !== 'PACK');
}

// The loose single-pack reference price for a sealed product: the PACK-type
// product of the same set (matched by set key — the SKU suffix stripped, the same
// keying the set logo uses, so twin sets sharing a release date stay distinct),
// at its latest tracked price. Lets the drill-down show the sealed-vs-loose
// premium without the pack ever ranking as a purchase. Returns { price, name } or
// null (no matching pack, or it has no usable price yet).
function loosePackFor(p) {
  if (!p || typeCategory(p.type) === 'PACK') return null;
  const key = setLogoKey(p.name);
  const pack = state.products.find(q => typeCategory(q.type) === 'PACK' && setLogoKey(q.name) === key);
  return pack && pack.price != null ? { price: pack.price, name: pack.name } : null;
}

function getFiltered() {
  // Start from the shared type+era scoped pool so the board's Value lens narrows
  // exactly like every chart; then apply the board-only search/verdict/sort.
  let data = [...visibleProducts()];
  const q = state.searchTerm.trim().toLowerCase();
  if (q) data = data.filter(p => p.name.toLowerCase().includes(q));
  if (state.verdictFilter !== 'all') data = data.filter(p => p.verdict && p.verdict.tone === state.verdictFilter);
  data.sort((a, b) => {
    if (state.sortKey === 'score') return b.score - a.score;
    // Best deal first, by verdict rank (which folds in the fair-price gap and
    // the weak-fit handling), tie-broken by the raw gap to fair price.
    if (state.sortKey === 'fair-gap') {
      const ar = a.verdict ? a.verdict.rank : 2.5;
      const br = b.verdict ? b.verdict.rank : 2.5;
      if (ar !== br) return ar - br;
      const av = a.fairGap == null ? Infinity : a.fairGap;
      const bv = b.fairGap == null ? Infinity : b.fairGap;
      return av - bv;
    }
    if (state.sortKey === 'set-value-booster') return b.svPerBooster - a.svPerBooster;
    if (state.sortKey === 'price-asc') return a.price - b.price;
    if (state.sortKey === 'price-desc') return b.price - a.price;
    if (state.sortKey === 'age') return b.age - a.age;
    if (state.sortKey === 'newest') return new Date(b.release) - new Date(a.release);
    return 0;
  });
  return data;
}

// The product pool the analytical charts and comparison views render — the two
// global scope filters (type category + era) applied, without the board's
// search/verdict filters or sort. One source of "what's in scope" so "show me
// only ETBs" or "only Scarlet & Violet" holds across every chart, not just the
// board table. activeType is a category (BOX/ETB/BUNDLE/PACK), so the ETB pill
// scopes to every Elite Trainer Box variant; activeEra is an ERAS key. The
// age-fit (fair prices) stays on analysisProducts() — the whole catalogue — so
// scoping the *display* here never changes a fair price.
function visibleProducts() {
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

// ── Date formatting helpers (ISO 8601: YYYY-MM-DD) ───────────
function formatISO(d) {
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
function fairPriceTrusted() {
  return !!state.ageFit && state.ageFit.r2 >= FAIR_PRICE_MIN_R2;
}

// ============================================================
// KPIs
// ============================================================
function updateKPIs() {
  // Sealed products only — loose packs are excluded from every ranking.
  const pool = analysisProducts();
  if (!pool.length) return;
  const sorted = [...pool].sort((a, b) => b.score - a.score);
  const topScore = sorted[0];
  document.getElementById('kpi-top').textContent = fmt(topScore.score, 1);
  document.getElementById('kpi-top-name').textContent = topScore.name;

  const bestVal = [...pool].sort((a, b) => b.svPerBooster - a.svPerBooster)[0];
  document.getElementById('kpi-best-val').textContent = fmt(bestVal.svPerBooster, 0) + '×';
  document.getElementById('kpi-best-val-name').textContent = bestVal.name;

  const newest = [...pool].sort((a, b) => new Date(b.release) - new Date(a.release))[0];
  document.getElementById('kpi-newest').textContent = new Date(newest.release).toLocaleDateString('en-SE', { month: 'short', day: 'numeric' });
  document.getElementById('kpi-newest-name').textContent = newest.name;
}

// ============================================================
// OVERVIEW — the answer, before the evidence
// ============================================================
// Leads the Analysis tab with what is cheap right now and by how much, so the
// page opens on a conclusion rather than on the dataset. Everything here is
// already derived (fairGap, verdict); this is presentation, not new maths.
//
// The honesty rule: when the age fit is too weak to trust, the verdict already
// ignores the fair price — so this must not rank by it either. It falls back to
// the weighted score and says why, rather than presenting a ranking built on a
// number the rest of the page is disregarding.
// The lead "Where to start" block: one shortlist with three lenses instead of
// the old two competing top-lists. Safe pick (age-weighted score) is the default
// and the conservative recommendation; Best deal (fair-price gap) and Best value
// (SV/Booster) are the raw signals, shown on every card so you can see where they
// agree. Age-penalised newcomers (ageWeight < 1) are pulled into a "high raw
// value, but new" group so a shiny unsettled set can't masquerade as the top pick
// — the divergence the age weight exists to create is shown, not hidden.
const START_COUNT = 5;
// The sell lens is the exit-side mirror: it ranks by sellStrength() (most
// sell-worthy first), so its sort reads high→low like value/deal's own leaders.
const START_LENS = {
  safe:  { sort: (a, b) => b.score - a.score },
  deal:  { sort: (a, b) => (a.fairGap ?? 1e9) - (b.fairGap ?? 1e9) },
  value: { sort: (a, b) => b.svPerBooster - a.svPerBooster },
  sell:  { sort: (a, b) => sellStrength(b, fairPriceTrusted()) - sellStrength(a, fairPriceTrusted()) },
};

function syncLensPills(activeLens) {
  document.querySelectorAll('#start-lens .pill').forEach(p => {
    const on = p.dataset.lens === activeLens;
    p.classList.toggle('active', on);
    p.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

// One card's three-metric line, the active lens emphasised.
function startMetrics(p, lens) {
  const gap = p.fairGap == null ? '—'
    : p.fairGap === 0 ? 'at fair'
    : `${Math.abs(p.fairGap)}% ${p.fairGap < 0 ? 'under' : 'over'}`;
  const m = [['safe', `score ${fmt(p.score, 0)}`], ['value', `${fmt(p.svPerBooster, 0)}× value`], ['deal', gap]];
  return `<div class="pick-metrics">${m.map(([k, t]) =>
    `<span class="pick-metric${k === lens ? ' active' : ''}">${t}</span>`).join('')}</div>`;
}

// The sell lens shows the exit-side facts instead of the buy triad: where the
// price sits vs fair (only when the fit is trustworthy), the 30-day move, and
// the un-backed-run-up tag when it's flagged. No per-item highlight — the lens
// pill already says what's active, and no fair claim is made on a weak fit.
function sellMetrics(p) {
  const trusted = fairPriceTrusted();
  const fair = (trusted && p.fairGap != null)
    ? `${Math.abs(p.fairGap)}% ${p.fairGap >= 0 ? 'over' : 'under'} fair`
    : 'fair n/a';
  const run = p.change30d != null ? `${p.change30d >= 0 ? '+' : ''}${fmt(p.change30d, 0)}% 30d` : '30d —';
  const items = [fair, run];
  if (p.runUp) items.push('un-backed run-up');
  return `<div class="pick-metrics">${items.map(t => `<span class="pick-metric">${t}</span>`).join('')}</div>`;
}

// The big right-hand figure — the active lens's headline number.
function startPrimary(p, lens) {
  if (lens === 'sell') {
    // The dominant sell driver: how far over fair (when trusted), else the
    // run-up magnitude. Red = caution, the page's negative tone.
    if (fairPriceTrusted() && p.fairGap != null && p.fairGap >= SELL.OVER_FAIR_MIN)
      return `<div class="pick-gap" style="color:var(--accent2)">${p.fairGap}%<span class="unit"> over</span></div>`;
    if (p.change30d != null && p.change30d > 0)
      return `<div class="pick-gap" style="color:var(--accent2)">+${fmt(p.change30d, 0)}%<span class="unit"> 30d</span></div>`;
    return `<div class="pick-gap">—</div>`;
  }
  if (lens === 'deal') {
    if (p.fairGap == null) return `<div class="pick-gap">—</div>`;
    const under = p.fairGap < 0;
    return `<div class="pick-gap"${under ? '' : ' style="color:var(--muted)"'}>${Math.abs(p.fairGap)}%<span class="unit"> ${under ? 'under' : 'over'}</span></div>`;
  }
  if (lens === 'value') return `<div class="pick-score">${fmt(p.svPerBooster, 0)}×<span class="unit"> value</span></div>`;
  return `<div class="pick-score">${fmt(p.score, 0)}<span class="unit"> score</span></div>`;
}

function startCard(p, lens, rank) {
  // The sell lens is worst-first, so a medal (which reads as "best") would be
  // wrong — rank 1 is the most sell-worthy, not a winner. Plain number there.
  const isSell = lens === 'sell';
  const medal = !isSell && (rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : '');
  const rankHtml = `<div class="pick-rank ${medal}">${rank}</div>`;
  // A young set (age weight < 1) is flagged in place: under Value it can top the
  // list, under Safe the same weight sinks it — the flag shows why it moved. It's
  // a buy-side note (about the score), so it's suppressed on the sell lens.
  const young = !isSell && p.ageWeight != null && p.ageWeight < 1;
  const flag = young
    ? `<div class="pick-flag">⚠ new set · age weight ${fmt(p.ageWeight, 2)} → score ${fmt(p.score, 0)}</div>` : '';
  return `
    <div class="pick-item${young ? ' is-new' : ''}">
      ${rankHtml}
      <div class="pick-info">
        <div class="pick-name"><button type="button" class="row-open" aria-haspopup="dialog">${p.name}</button></div>
        <div class="pick-meta">${typeLabel(p.type)} · ${money(p.price)}</div>
        ${isSell ? sellMetrics(p) : startMetrics(p, lens)}
        ${flag}
      </div>
      ${startPrimary(p, lens)}
    </div>`;
}

function wirePicks(container, picks) {
  [...container.querySelectorAll('.row-open')].forEach((btn, i) => {
    btn.addEventListener('click', () => openDrill(picks[i].name));
  });
}

function renderOverview() {
  const lead = document.getElementById('overview-lead');
  const list = document.getElementById('overview-deals');
  const unprovenEl = document.getElementById('overview-unproven');
  if (!lead || !list) return;

  const pool = visibleProducts();   // pack-excluded and scoped to the global type filter
  const trusted = fairPriceTrusted();

  // The Deal lens leans on the fair price; when the fit is weak it isn't
  // trustworthy, so fall back to the safe pick and say so. The Sell lens keeps
  // ranking (sellStrength drops the fair term itself when the fit is weak — the
  // same honesty rule), but says it's leaning on run-ups alone.
  let lens = state.startLens, fitNote = '';
  if (lens === 'deal' && !trusted) {
    lens = 'safe';
    fitNote = ' The age fit is too weak to price against right now, so this falls back to the safe pick.';
  } else if (lens === 'sell' && !trusted) {
    fitNote = ' The age fit is too weak to price against right now, so this ranks by recent un-backed run-ups alone.';
  }
  syncLensPills(lens);

  // Every lens ranks the same pool; the metric decides. Safe uses the
  // age-weighted score, so a new set only reaches this list if it is strong
  // enough to survive its own penalty — which is exactly the point of the
  // penalty — and it's flagged ⚠ when it does. Deal ranks by gap to fair price
  // (headline %), Value by raw SV/Booster (headline ×), both showing the new
  // sets they naturally rank higher.
  lead.innerHTML = {
    safe:  `Ranked by <strong>age-weighted score</strong> — value adjusted for how settled a set is. A brand-new release earns a place here only if it's strong enough to survive the age penalty (marked ⚠ when it does).`,
    deal:  `Ranked by <strong>gap to fair price</strong> — the cheapest right now for their age. New sets are marked ⚠.`,
    value: `Ranked by <strong>value per booster</strong> — the most set value per booster, before any age adjustment. New sets are marked ⚠.`,
    sell:  `Ranked by <strong>how sell-worthy they look</strong> — most over fair price, or on an un-backed run-up (price rose while set value didn't follow). A momentum-and-fit read, not advice.`,
  }[lens] + fitNote;

  // The sell lens only lists genuine exit candidates (sellStrength > 0) — a
  // fairly-priced, quiet product doesn't belong on a "consider selling" list —
  // whereas the buy lenses always rank the whole visible pool.
  const candidates = lens === 'sell' ? pool.filter(p => sellStrength(p, trusted) > 0) : pool;
  const ranked = [...candidates].sort(START_LENS[lens].sort).slice(0, START_COUNT);
  if (unprovenEl) unprovenEl.innerHTML = '';   // (kept for layout; the group is now inline)

  if (!ranked.length) {
    list.innerHTML = `<div class="overview-empty">${lens === 'sell'
      ? 'Nothing looks over-valued right now — no tracked product is meaningfully over fair price or on an un-backed run-up.'
      : 'No products to rank — clear the type filter, or add data in Data Entry.'}</div>`;
    return;
  }
  list.innerHTML = ranked.map((p, i) => startCard(p, lens, i + 1)).join('');
  wirePicks(list, ranked);
}

// ============================================================
// THE BOARD — one panel, three lenses
// ============================================================
// The board consolidates what were three lookalike tables (the value board,
// Relative Value, Momentum) into one panel with a Value / Relative / Momentum
// pill toggle. All three still render through the same renderGroupTree() tree
// and keep their own <tbody> + render function; the lens only swaps which
// table-wrap is visible and hides the Value-only filter controls (verdict +
// sort — the other two lenses have a fixed ranking). Search and the Type filter
// scope every lens.
function syncBoardLensPills() {
  document.querySelectorAll('#board-lens .pill').forEach(p => {
    const on = p.dataset.lens === state.boardLens;
    p.classList.toggle('active', on);
    p.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

// Show the active lens's table, hide the others, toggle the Value-only controls,
// then render the active lens. The two hidden tables are not rendered until
// selected (renderBoard renders only the active one), so switching is a cheap
// re-render rather than three up front.
function applyBoardLens() {
  syncBoardLensPills();
  const isValue = state.boardLens === 'value';
  document.getElementById('board-view-value').hidden    = !isValue;
  document.getElementById('board-view-relative').hidden = state.boardLens !== 'relative';
  document.getElementById('board-view-momentum').hidden = state.boardLens !== 'momentum';
  document.querySelectorAll('.value-lens-ctrl').forEach(el => { el.hidden = !isValue; });
  // Only the wide 9-column Value lens can overflow a phone; the other two drop
  // to two columns and fit, so their swipe hint would be a lie.
  document.getElementById('board-scroll-hint').hidden = !isValue;
  // The set/product comparison chart rides the Relative and Momentum lenses only.
  document.getElementById('board-lens-chart').hidden = isValue;
  renderBoard();
}

// Render whichever lens is active. Each render fills its own <tbody> and updates
// the shared badge + lens-hint line. Called on lens switch and by every path
// that re-renders the board (INIT, applyNewData, type/currency/age changes).
function renderBoard() {
  if (state.boardLens === 'value')      updateTable();
  else if (state.boardLens === 'relative') renderRelativeValue();
  else                            renderMomentum();
  // Relative/Momentum also carry the set-vs-product comparison chart.
  if (state.boardLens !== 'value') renderBoardLensChart();
}

function setBoardHint(text) {
  const el = document.getElementById('board-lens-hint');
  if (el) el.textContent = text;
}

// ── The Relative/Momentum comparison chart ──────────────────
// A diverging horizontal bar chart of the active lens's metric, rolled up so you
// can compare whole releases at a glance — the set-level view the collapsed tree
// can't give. Relative plots **Δ vs peers** (SV/Booster minus the expected-for-
// age value, in ×); Momentum plots the **30-day price change** (%). Sets mode
// (default) means each product's metric over its set (by set key, matching the
// board tree); Products mode ranks products. Positive is green, negative red —
// the same sign convention as the tables. Capped to the strongest movers so the
// height stays bounded (see CAP); the scroll area holds the rest.
let boardLensChart = null;
const BOARD_CHART_CAP = 12;   // biggest movers shown; the rest scroll

function shortProductName(name) {
  return name.replace(' Booster Box', '').replace(' Booster Bundle', '')
             .replace(' Elite Trainer Box', '').replace(' ETB', '');
}

function renderBoardLensChart() {
  const canvas = document.getElementById('board-lens-canvas');
  if (!canvas) return;
  const isRel = state.boardLens === 'relative';

  // Same pool the lens table uses: type filter + the board search.
  const q = state.searchTerm.trim().toLowerCase();
  const pool = visibleProducts().filter(p => !q || p.name.toLowerCase().includes(q));

  // Per-product metric for the active lens (null = not computable, dropped).
  const resByName = isRel ? new Map(peerResiduals(pool, state.ageFit).map(r => [r.name, r.residual])) : null;
  const metric = p => {
    if (isRel) return resByName.get(p.name) ?? null;
    const m = computeMomentum(p.name);
    return m ? m.change30d : null;
  };

  // Roll up to rows: sets (mean over members) or products.
  let rows;
  if (state.boardChartMode === 'set') {
    rows = boardSets(pool).map(s => {
      const vals = s.products.map(metric).filter(v => v != null);
      return vals.length ? { label: s.label, value: vals.reduce((a, b) => a + b, 0) / vals.length } : null;
    }).filter(Boolean);
  } else {
    rows = pool.map(p => { const v = metric(p); return v == null ? null : { label: shortProductName(p.name), value: v }; })
               .filter(Boolean);
  }
  // Bound the height: past the cap, keep the biggest movers by magnitude (up or
  // down), dropping the near-zero middle — a comparison chart wants the extremes,
  // not a wall of stubs. Then sort what's left by value for the diverging shape.
  const cap = document.getElementById('board-chart-cap');
  const unit = isRel ? '×' : '%';
  let capped = false;
  if (rows.length > BOARD_CHART_CAP) {
    rows = [...rows].sort((a, b) => Math.abs(b.value) - Math.abs(a.value)).slice(0, BOARD_CHART_CAP);
    capped = true;
  }
  rows.sort((a, b) => b.value - a.value);
  const modeWord = state.boardChartMode === 'set' ? 'set' : 'product';
  const metricWord = isRel ? 'Δ vs peers' : '30-day price change';
  if (cap) cap.textContent = rows.length
    ? `${state.boardChartMode === 'set' ? 'mean ' : ''}${metricWord} per ${modeWord}${capped ? ` · ${BOARD_CHART_CAP} biggest moves` : ''}`
    : '';

  // Height from the bar count (a wrapper height, not a canvas one — Chart.js
  // sizes the canvas to its parent), so the capped scroll area can hold it.
  const wrap = document.getElementById('board-lens-wrap');
  if (wrap) wrap.style.height = Math.max(140, rows.length * 26 + 24) + 'px';

  const labels = rows.map(r => r.label);
  const values = rows.map(r => parseFloat(r.value.toFixed(1)));
  const colors = values.map(v => v >= 0 ? COLOR.green : COLOR.red);
  canvas.setAttribute('aria-label',
    `${metricWord} by ${modeWord}. ${rows.length ? `Best: ${labels[0]} at ${values[0]}${unit}.` : 'No data.'} The table below lists every row.`);

  if (boardLensChart) boardLensChart.destroy();
  if (!rows.length) return;
  boardLensChart = new Chart(canvas, {
    type: 'bar',
    data: { labels, datasets: [{ data: values, backgroundColor: colors, borderRadius: 4, borderSkipped: false }] },
    options: {
      indexAxis: 'y',
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: {
        callbacks: { label: ctx => ` ${ctx.parsed.x > 0 ? '+' : ''}${ctx.parsed.x}${unit} ${isRel ? 'vs age-expected' : 'over 30 days'}` }
      }},
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 }, callback: v => (v > 0 ? '+' : '') + v + unit } },
        y: { grid: { display: false }, ticks: { color: COLOR.muted, font: { family: 'DM Sans', size: 10 } } }
      }
    }
  });
}

// ============================================================
// TABLE
// ============================================================
// The board is a collapsible Era → Set → Product tree. getFiltered() still does
// the type/search/verdict filtering and the sort; the tree just nests the result
// so a long catalogue reads as an overview (era + set headline rows) before you
// drill into products. Eras render newest-first (ERAS order), sets newest-release
// first, products in getFiltered's sort order. A live search opens every group.
function updateTable() {
  const data = getFiltered();
  document.getElementById('board-badge').textContent = `${data.length} product${data.length === 1 ? '' : 's'}`;
  setBoardHint('Every tracked product, ranked by your chosen sort — the line under each name is the plain-language verdict.');
  updateFairFitNote();
  const tbody = document.getElementById('product-tbody');
  tbody.innerHTML = '';
  if (!data.length) {
    tbody.innerHTML = `<tr><td colspan="9"><div class="portfolio-empty">No products match — clear the search or verdict filter.</div></td></tr>`;
    return;
  }
  const maxScore = Math.max(...data.map(p => p.score));
  const searching = state.searchTerm.trim() !== '';

  renderBoardList(tbody, data, {
    colspan: 9,
    expandedEras: state.expandedEras, expandedSets: state.expandedSets,
    rerender: updateTable,
    searching,
    tail: eraSummaryTail,
    leaf: p => productRowTr(p, maxScore),
  });
}

// Generic Era → Set → Product tree, shared by the board (§01) and the
// analytical tables (§04 Relative Value, §06 Momentum). It groups `products`
// by era (newest era first, ERAS order) then set (newest release first), and
// appends collapsible headline rows plus, where open, each product's leaf row.
// `ctx` carries everything table-specific: the headline `colspan`, the two
// expand-state Sets, the `rerender` to run on toggle, whether a live search
// forces every group open, an optional era `tail` summariser, and the `leaf`
// builder for a product row. Products must carry `release`/`svPerBooster`/
// `fairGap`/`price` — groupStats() reads them for the headline aggregates.
function renderGroupTree(tbody, products, ctx) {
  const byEra = new Map();
  for (const p of products) {
    const era = eraForRelease(p.release) || { key: '—', label: 'Unknown era' };
    if (!byEra.has(era.key)) byEra.set(era.key, { era, products: [] });
    byEra.get(era.key).products.push(p);
  }
  for (const key of [...ERAS.map(e => e.key), '—']) {
    const grp = byEra.get(key);
    if (!grp) continue;
    const eraOpen = ctx.searching || ctx.expandedEras.has(key);
    tbody.appendChild(groupRow('era', key, grp.era.label, groupStats(grp.products), eraOpen, ctx.tail ? ctx.tail(grp.products) : null, ctx));
    if (!eraOpen) continue;
    for (const set of boardSets(grp.products)) {
      const setKey = `${key}::${set.key}`;
      const setOpen = ctx.searching || ctx.expandedSets.has(setKey);
      tbody.appendChild(groupRow('set', setKey, set.label, groupStats(set.products), setOpen, null, ctx));
      if (!setOpen) continue;
      for (const p of set.products) tbody.appendChild(ctx.leaf(p));
    }
  }
}

// Top-N + "show all": the shared board body renderer for all three lenses. By
// default it leads with the best BOARD_TOP_N products (flat, in the incoming sort
// order) and offers a "show all" row that expands to the full Era→Set→Product tree
// — generalising the "Where to start" shortlist. A live search bypasses the cap
// entirely (the tree force-expands so every match is visible). `products` arrives
// pre-sorted by the caller; `ctx` is the same object renderGroupTree() takes.
const BOARD_TOP_N = 12;
function renderBoardList(tbody, products, ctx) {
  const capped = !ctx.searching && !state.boardShowAll && products.length > BOARD_TOP_N;
  if (capped) {
    products.slice(0, BOARD_TOP_N).forEach(p => tbody.appendChild(ctx.leaf(p)));
    tbody.appendChild(boardMoreRow(products.length, ctx, true));
  } else {
    renderGroupTree(tbody, products, ctx);
    if (!ctx.searching && products.length > BOARD_TOP_N)
      tbody.appendChild(boardMoreRow(products.length, ctx, false));
  }
}

// The full-width "show all / show fewer" footer row inside the board body.
function boardMoreRow(total, ctx, showingTopN) {
  const tr = document.createElement('tr');
  tr.className = 'board-more-row';
  const label = showingTopN
    ? `Showing the top ${BOARD_TOP_N} of ${total} — show all, grouped by era ▾`
    : `Show the top ${BOARD_TOP_N} only ▴`;
  tr.innerHTML = `<td colspan="${ctx.colspan}"><button type="button" class="board-more-btn">${label}</button></td>`;
  tr.querySelector('button').addEventListener('click', () => { state.boardShowAll = !state.boardShowAll; ctx.rerender(); });
  return tr;
}

// Group a product list into sets by set key (the SKU suffix stripped, so twin
// sets sharing a release date — Black Bolt / White Flare — stay distinct),
// newest release first; products keep their incoming (sorted) order within a set.
function boardSets(products) {
  const map = new Map();
  for (const p of products) {
    const k = setLogoKey(p.name);
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(p);
  }
  return [...map.entries()].map(([key, ps]) => ({
    key, products: ps,
    label: setLabel(ps.map(p => p.name)),
    release: ps.reduce((m, p) => (p.release > m ? p.release : m), ps[0].release),
  })).sort((a, b) => (a.release < b.release ? 1 : a.release > b.release ? -1 : 0));
}

// The trailing "newest <set>" clause on an era headline row.
function eraSummaryTail(products) {
  const sets = boardSets(products);
  return sets.length ? `newest ${sets[0].label}` : '';
}

// A collapsible Era or Set headline row (spans the board), with a real <button>
// disclosure + aria-expanded and the group's aggregate stats. The whole row
// toggles for the mouse; the button is the keyboard/AT target.
function groupRow(level, key, label, st, open, tail, ctx) {
  const tr = document.createElement('tr');
  tr.className = `grp-row grp-${level}`;
  const svb   = st.meanSvb != null ? ` · avg ${fmt(st.meanSvb, 0)}×` : '';
  const gap   = st.meanFairGap != null ? ` · ${st.underFair} under fair` : '';
  const price = st.minPrice != null ? ` · ${money(st.minPrice)}–${money(st.maxPrice)}` : '';
  const stats = `${st.count} product${st.count === 1 ? '' : 's'}${svb}${gap}${price}${tail ? ' · ' + tail : ''}`;
  tr.innerHTML = `<td colspan="${ctx.colspan}">
    <button type="button" class="grp-toggle" aria-expanded="${open}">
      <span class="grp-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>
      <span class="grp-name">${label}</span>
    </button><span class="grp-stats">${stats}</span>
  </td>`;
  const toggle = () => {
    const set = level === 'era' ? ctx.expandedEras : ctx.expandedSets;
    if (set.has(key)) set.delete(key); else set.add(key);
    ctx.rerender();
  };
  tr.addEventListener('click', toggle);
  tr.querySelector('.grp-toggle').addEventListener('click', e => { e.stopPropagation(); toggle(); });
  return tr;
}

// One product row — the board's leaf, the same nine columns as the flat board.
// The whole row opens the drill-down for the mouse; the named button is the
// keyboard/AT target (a bare tabindex/role on the <tr> would strip row semantics),
// and stopPropagation keeps the two handlers from firing twice.
function productRowTr(p, maxScore) {
  const tr = document.createElement('tr');
  tr.className = 'grp-product';
  const svClass = p.svPerBooster >= 150 ? 'val-excellent' : p.svPerBooster >= 80 ? 'val-good' : 'val-poor';
  const scoreW = maxScore > 0 ? Math.round((p.score / maxScore) * 100) : 0;
  const color = scoreColor(p.score);
  const trend = getTrend(p.name);
  tr.innerHTML = `
    <td class="product-name" title="${p.name}">
      <span class="pn-head">${selCheckbox(p.name)}${isBuySignal(p.name) ? '<span class="buy-flag" role="img" aria-label="Buy signal" title="Price dropped ≥5% but set value held steady — potential buy opportunity"><svg class="icon" aria-hidden="true"><use href="#i-deal"/></svg></span>' : ''}${isSellSignal(p.name) ? '<span class="sell-flag" role="img" aria-label="Sell caution" title="Price rose ≥5% but set value did not follow — a run-up not backed by value"><svg class="icon" aria-hidden="true"><use href="#i-trend-up"/></svg></span>' : ''}${alertFlag(p.name)}<button type="button" class="row-open" aria-haspopup="dialog">${p.name}</button></span>
      ${verdictLine(p)}
    </td>
    <td class="col-detail">${typeBadge(p.type)}</td>
    <td class="num">${money(p.price)}</td>
    <td class="num">${fairPriceCell(p)}</td>
    <td class="num col-detail">${money(p.setVal)}</td>
    <td class="num col-detail">${money(p.pricePerBooster, 1)}</td>
    <td class="num col-detail ${svClass}">${fmt(p.svPerBooster, 1)}×</td>
    <td class="num col-detail">${fmt(p.age, 1)}</td>
    <td class="col-detail">
      <div class="score-bar-wrap">
        <div class="score-bar-bg"><div class="score-bar-fill" style="width:${scoreW}%;background:${color}"></div></div>
        <div class="score-val" style="color:${color}">${fmt(p.score, 1)}</div>
        <span class="${trend > 0 ? 'trend-up' : trend < 0 ? 'trend-down' : 'trend-neutral'}" aria-hidden="true">${trend > 0 ? '▲' : trend < 0 ? '▼' : '—'}</span><span class="sr-only">${trend > 0 ? 'trending up' : trend < 0 ? 'trending down' : 'flat'}</span>
      </div>
    </td>
  `;
  tr.addEventListener('click', e => { if (e.target.closest('.sel-check')) return; openDrill(p.name); });
  tr.querySelector('.row-open').addEventListener('click', e => { e.stopPropagation(); openDrill(p.name); });
  return tr;
}

// The verdict shown as a small line under the product name — the row's plain-
// language headline. Text-first (the label carries the meaning without colour);
// tone only tints it. A dot marker keeps it a non-colour cue too.
function verdictLine(p) {
  const v = p.verdict;
  if (!v) return '';
  const col = v.tone === 'good' ? 'var(--accent4)' : v.tone === 'bad' ? 'var(--accent2)' : 'var(--muted)';
  const mark = v.tone === 'good' ? '▲' : v.tone === 'bad' ? '▼' : '•';
  return `<span class="verdict-line" style="color:${col}">${mark} ${v.label}</span>`;
}

// One board cell: the fair price in euros plus the signed gap of the live
// price vs fair (▼ under = a deal, green; ▲ over = expensive, red). Greyed with
// no colour cue when the age fit is too weak to trust (see fairPriceTrusted).
function fairPriceCell(p) {
  if (p.fairPrice == null) return '<span style="color:var(--muted)">—</span>';
  const trusted = fairPriceTrusted();
  const priceCol = trusted ? 'var(--text)' : 'var(--muted)';
  const title = trusted ? '' : ' title="Low fit confidence — the age trend is weak, so treat this as a rough guide."';
  let gap = '';
  if (p.fairGap != null) {
    const under = p.fairGap < 0;
    const gapCol = !trusted ? 'var(--muted)' : under ? 'var(--accent4)' : 'var(--accent2)';
    const arrow = p.fairGap === 0 ? '' : under ? '▼ ' : '▲ ';
    const label = p.fairGap === 0 ? 'at fair' : `${Math.abs(p.fairGap)}% ${under ? 'under' : 'over'}`;
    gap = `<span class="fair-gap" style="color:${gapCol}">${arrow}${label}</span>`;
  }
  return `<span style="color:${priceCol}"${title}>${money(p.fairPrice)}</span>${gap}`;
}

// Surface the fit confidence (R²) in the Fair Price column header, greyed when
// below the trust threshold so the whole column reads as low-confidence at once.
function updateFairFitNote() {
  const note = document.getElementById('fair-fit-note');
  if (!note) return;
  const fit = state.ageFit ? fitConfidence(state.ageFit.r2) : null;
  if (!fit) { note.hidden = true; return; }
  note.hidden = false;
  // The band in words. The statistic itself lives in the drill-down, where
  // there is room to say what it means — a bare "R² 0.39" on the board reads
  // as more authoritative than a weak fit deserves.
  note.textContent = fit.label;
  note.style.color = fit.key === 'strong' ? 'var(--accent4)'
                   : fit.key === 'moderate' ? 'var(--accent)'
                   : 'var(--muted)';
  note.setAttribute('aria-label', `Fair price confidence: ${fit.label}. How this is worked out`);
}

// Board ▲/▼ arrow and 💰 flag — math in metrics.js (trendDirection/buySignal);
// these wrappers resolve the product's history from the app state.
function getTrend(name) {
  const h = state.historicalData[name];
  return h ? trendDirection(h.price) : 0;
}

function isBuySignal(name) {
  return buySignal(state.historicalData[name]);
}

// The sell caution (price ran up, set value didn't follow) — mirror of the buy
// flag. Suppressed on a product that also shows a buy signal (they're opposite
// price moves, so both can't be true; the guard is belt-and-braces).
function isSellSignal(name) {
  return sellSignal(state.historicalData[name]) && !buySignal(state.historicalData[name]);
}

// ============================================================
// TREND CHART
// ============================================================
// ── Comparison views (§03 Price History, §04 SV/Booster trend) ──
// Both sections are the same interaction: a Products⇄Sets mode toggle, a
// multi-select (add via the dropdown, remove via a chip), one line per
// selection from a capped palette, and the chart's own legend as the show/hide
// toggle. The per-metric differences (what a line plots, the y-axis) come in
// through cfg, so the two views can't drift. Every series plots {x: timestamp,
// y} points on the shared time x-axis (timeXScale/timePoints) with spanGaps:true,
// so 3+ series with uneven snapshot coverage line up by real date and a long gap
// interpolates straight to the next sample. Set mode rolls a set (products sharing a release) up with meanSeries();
// the type filter is applied via visibleProducts() so "ETB only" holds here too.

registerRangeTarget('hist',      { charts: () => [cmpHist.getChart()] });
registerRangeTarget('svb',       { charts: () => [cmpSvb.getChart()] });
registerRangeTarget('portfolio', { charts: () => [portfolioValueChart] });
registerRangeTarget('drill',     { charts: () => [drillPriceChart, drillSvbChart] });
registerRangeTarget('zoom',      { rebuild: () => rebuildZoomChart() });

// ── Cross-filter selection controller ──
// Every mutation of the shared product selection goes through here, then
// refreshSelectionViews() re-syncs all the surfaces in one place: the board row
// checkboxes, both comparison charts (Product mode) and the scatter highlight.
function toggleSelection(name, on) {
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

function clearSelection() {
  if (!state.selectedProducts.size) return;
  state.selectedProducts.clear();
  refreshSelectionViews();
}

// Seed a default so the charts aren't empty on first paint (or after a data
// reload emptied a stale selection) — but never override a live user selection.
// The chart selection starts empty — no product is pre-marked on the Analysis
// tab. The comparison charts (Product mode) and the scatter cross-highlight are
// all driven by selectedProducts, so an empty set means a clean, unhighlighted
// first paint until the user ticks a board row or a chart picker.

// Drop selected names no longer in the data (after a reload), so the count/clear
// bar and the charts stay honest.
function pruneSelection() {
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

function renderSelectionBar() {
  const bar = document.getElementById('chart-selection');
  if (!bar) return;
  const n = state.selectedProducts.size;
  bar.hidden = n === 0;
  const count = document.getElementById('selection-count');
  if (count) count.textContent = n === 1 ? '1 product selected' : `${n} products selected`;
}

// The board-row checkbox that toggles a product in the shared selection. Product
// names are already inlined unescaped across the board rows (admin-controlled
// data), so this matches; escHtml isn't usable here (it's in the TDZ during INIT).
function selCheckbox(name) {
  return `<input type="checkbox" class="sel-check" data-name="${name}"${state.selectedProducts.has(name) ? ' checked' : ''} aria-label="Select ${name} to compare in the charts">`;
}

function createCompareView(cfg) {
  let mode = 'product';   // 'product' | 'set' | 'era'
  let sel = [];           // product names (product), release dates (set) or era keys (era)
  let chart = null;

  const el = id => document.getElementById(id);
  // The noun/article for the current mode, for the picker + empty-chip copy.
  const noun = () => (mode === 'era' ? 'era' : mode === 'set' ? 'set' : 'product');
  const article = () => (mode === 'era' ? 'an' : 'a');

  // Selectable items for the current mode, respecting the global type filter.
  // Set and Era are both roll-up modes (members averaged); product is the leaf.
  function options() {
    if (mode === 'era') {
      return groupEras(visibleProducts()).map(e => ({ key: e.key, label: e.label, members: e.members }));
    }
    if (mode === 'set') {
      return groupSets(visibleProducts()).map(s => ({ key: s.release, label: s.label, members: s.members }));
    }
    return visibleProducts()
      .filter(p => state.historicalData[p.name])
      .map(p => ({ key: p.name, label: shortName(p.name) }));
  }
  function optByKey(key) { return options().find(o => o.key === key); }

  function refreshAddSelect() {
    const s = el(cfg.addId);
    if (!s) return;
    const chosen = new Set(sel);
    const avail = options().filter(o => !chosen.has(o.key));
    const atCap = sel.length >= COMPARE_CAP;
    s.innerHTML = '';
    const ph = document.createElement('option');
    ph.value = '';
    ph.textContent = atCap ? `Max ${COMPARE_CAP} lines` : `+ Add ${noun()}…`;
    ph.selected = true;
    s.appendChild(ph);
    avail.forEach(o => {
      const opt = document.createElement('option');
      opt.value = o.key; opt.textContent = o.label;
      s.appendChild(opt);
    });
    s.disabled = atCap || avail.length === 0;
  }

  function renderChips() {
    const host = el(cfg.chipsId);
    if (!host) return;
    host.innerHTML = '';
    if (!sel.length) {
      host.innerHTML = mode === 'product'
        ? `<span class="cmp-empty">No products selected — tick a board row, or add one here.</span>`
        : `<span class="cmp-empty">Add ${article()} ${noun()} to chart it.</span>`;
      return;
    }
    sel.forEach((key, i) => {
      const o = optByKey(key);
      const label = o ? o.label : key;
      const chip = document.createElement('span');
      chip.className = 'cmp-chip';
      chip.innerHTML = `<span class="dot" style="background:${COMPARE_PALETTE[i % COMPARE_CAP]}"></span>` +
                       `<span>${label}</span><button type="button" aria-label="Remove ${label}" title="Remove">×</button>`;
      // Product mode is the shared cross-filter selection — removing a chip drops
      // it everywhere (both charts, the scatter, the board checkbox). Set/Era
      // roll-ups keep their own per-chart selection.
      chip.querySelector('button').addEventListener('click', () => {
        if (mode === 'product') toggleSelection(key, false);
        else { sel = sel.filter(k => k !== key); sync(); }
      });
      host.appendChild(chip);
    });
  }

  // Aligned data array for one selection key in the current mode. Set and Era
  // both roll their members up with meanSeries (via cfg.setMemberLine); product
  // is the leaf line.
  function lineFor(key) {
    if (mode !== 'product') {
      const o = optByKey(key);
      return o ? meanSeries(o.members.map(cfg.setMemberLine)) : [];
    }
    return cfg.productLine(key);
  }

  function render() {
    const datasets = sel.map((key, i) => {
      const o = optByKey(key);
      const color = COMPARE_PALETTE[i % COMPARE_CAP];
      return {
        label: o ? o.label : key,
        data: timePoints(lineFor(key)),
        borderColor: color, backgroundColor: color + '20', pointBackgroundColor: color,
        // Continuous line: no dots by default; a point surfaces only where you
        // hover (interaction mode is 'index', so the whole date lights up).
        tension: 0.4, pointRadius: 0, pointHoverRadius: 5, borderWidth: 2, fill: false, spanGaps: true, yAxisID: 'y'
      };
    });

    // Single-product extra (§06 overlays the set-value line when exactly one
    // product is charted) — preserves the old one-product richness.
    let extraScales = {};
    const hasExtra = mode === 'product' && sel.length === 1 && !!cfg.singleExtra;
    if (hasExtra) {
      const ex = cfg.singleExtra(sel[0]);
      if (ex) { datasets.push(ex.dataset); extraScales = ex.scale; }
    }

    const scales = Object.assign(
      { x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, cfg.rangeKey) },
      mode === 'product' ? cfg.productScale(hasExtra) : cfg.setScale(),   // set + era share the roll-up (per-booster) axis
      extraScales
    );

    if (chart) chart.destroy();
    chart = new Chart(el(cfg.canvasId), {
      type: 'line',
      data: { datasets },   // {x,y} time points — no category labels
      options: {
        responsive: true,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, boxWidth: 12 } },
          tooltip: { callbacks: Object.assign(
            { title: timeTooltipTitle, label: ctx => cfg.tooltip(ctx, mode) },
            cfg.afterBody ? { afterBody: cfg.afterBody } : {}
          ) }
        },
        scales
      }
    });
  }

  function sync() { refreshAddSelect(); renderChips(); render(); }

  // Product mode reads the SHARED cross-filter selection (the board checkboxes +
  // both charts edit one set), scoped to charted products and capped.
  function pullSharedSel() {
    const valid = new Set(options().map(o => o.key));   // products with history in the current scope
    sel = [...state.selectedProducts].filter(k => valid.has(k)).slice(0, COMPARE_CAP);
  }
  // Re-pull the shared selection and re-render — a no-op unless in Product mode.
  // Called by refreshSelectionViews() whenever the selection changes anywhere.
  function syncSelection() { if (mode === 'product') { pullSharedSel(); sync(); } }

  // Drop selections that vanished (data reload / type filter), then re-sync.
  // Product mode mirrors the shared selection; Set/Era keep their own per-chart
  // selection and seed a default when empty. Public — called after data loads and
  // on filter change.
  function refresh() {
    if (mode === 'product') { pullSharedSel(); sync(); return; }
    const valid = new Set(options().map(o => o.key));
    sel = sel.filter(k => valid.has(k));
    if (!sel.length) {
      const opts = options();
      const seed = opts.find(o => o.key === cfg.defaultKey) || opts[0];
      if (seed) sel = [seed.key];
    }
    if (sel.length > COMPARE_CAP) sel = sel.slice(0, COMPARE_CAP);
    sync();
  }

  function init() {
    const mg = el(cfg.modeId);
    if (mg) mg.querySelectorAll('.pill').forEach(btn => {
      btn.addEventListener('click', () => {
        if (mode === btn.dataset.mode) return;
        mode = btn.dataset.mode;
        mg.querySelectorAll('.pill').forEach(b => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-pressed', String(b === btn));
        });
        sel = [];
        refresh();
      });
    });
    const s = el(cfg.addId);
    if (s) s.addEventListener('change', e => {
      const key = e.target.value;
      if (!key) return;
      // Product mode adds to the SHARED selection (drives both charts + the
      // scatter + the board checkbox); Set/Era add to this chart's own selection.
      if (mode === 'product') { toggleSelection(key, true); e.target.value = ''; return; }
      if (!sel.includes(key) && sel.length < COMPARE_CAP) sel.push(key);
      sync();
    });
    refresh();
  }

  return { init, refresh, syncSelection, getChart: () => chart };
}

// §06 Price History — price per product, in the active display currency (set
// mode rolls up as average price-per-booster, since a raw average across a box
// and a bundle is meaningless). The line builders convert € → the active
// currency; the axes/tooltip then label the already-converted values with
// symFmt. refresh() re-runs the builders, so a currency switch re-converts.
const cmpHist = createCompareView({
  canvasId: 'trend-chart', rangeKey: 'hist', modeId: 'hist-mode', addId: 'hist-add', chipsId: 'hist-chips',
  defaultKey: 'Surging Sparks Booster Box',
  productLine: name => { const h = state.historicalData[name]; const r = fxRate(); return h ? h.price.map(v => v != null ? v * r : null) : []; },
  setMemberLine: name => {
    const h = state.historicalData[name];
    const p = state.products.find(x => x.name === name);
    const b = p ? boostersFromType(p.type) : null;
    if (!h || !b) return [];
    const r = fxRate();
    return h.price.map(v => v != null ? parseFloat((v / b * r).toFixed(2)) : null);
  },
  productScale: hasExtra => ({
    y: {
      type: 'linear', position: 'left', grid: { color: 'rgba(255,255,255,0.05)' },
      ticks: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, callback: v => symFmt(v) },
      title: { display: true, text: hasExtra ? 'Product Price' : 'Price', color: COLOR.muted, font: { family: 'DM Mono', size: 9 } }
    }
  }),
  setScale: () => ({
    y: {
      grid: { color: 'rgba(255,255,255,0.05)' },
      ticks: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, callback: v => symFmt(v, 1) },
      title: { display: true, text: `${curMeta().symbol || curMeta().suffix.trim()} / Booster`, color: COLOR.muted, font: { family: 'DM Mono', size: 9 } }
    }
  }),
  singleExtra: name => {
    const h = state.historicalData[name];
    if (!h) return null;
    const r = fxRate();
    return {
      dataset: {
        label: 'Set Value', data: timePoints(h.setVal.map(v => v != null ? v * r : null)),
        borderColor: COLOR.gold, backgroundColor: alpha(COLOR.gold, 0.05),
        tension: 0.4, pointRadius: 0, pointHoverRadius: 5, borderWidth: 2, borderDash: [5, 4],
        fill: false, spanGaps: true, yAxisID: 'ySetVal'
      },
      scale: {
        ySetVal: {
          type: 'linear', position: 'right', grid: { drawOnChartArea: false },
          ticks: { color: COLOR.gold, font: { family: 'DM Mono', size: 10 }, callback: v => symFmt(v) },
          title: { display: true, text: 'Set Value', color: COLOR.gold, font: { family: 'DM Mono', size: 9 } }
        }
      }
    };
  },
  tooltip: (ctx, mode) => ` ${ctx.dataset.label}: ${ctx.parsed.y != null ? symFmt(ctx.parsed.y) : '—'}${mode !== 'product' && ctx.dataset.yAxisID === 'y' ? ' /booster' : ''}`
});

// ============================================================
// SCATTER CHART
// ============================================================
let scatterChart = null;
function renderScatterChart() {
  const pool = visibleProducts();
  // Global type filter, by category: one series per category (all four when ALL).
  // Empty categories are dropped so a category with no products (e.g. PACK when
  // none are tracked) doesn't add a lonely empty legend entry.
  const cats = state.activeType === 'ALL' ? TYPE_CATEGORIES : [state.activeType];
  // Cross-highlight: when products are selected, the picked points stay lit (full
  // colour, larger, ringed) and the rest dim — a highlight, not a filter, so the
  // age-fit line keeps its whole-catalogue context (the PowerBI default).
  const anySel = state.selectedProducts.size > 0;
  const datasets = cats.map(cat => {
    const pts = pool.filter(p => typeCategory(p.type) === cat);
    const hue = CATEGORY_COLOR[cat] || COLOR.muted;
    const lit = p => !anySel || state.selectedProducts.has(p.name);
    return {
      label: cat,
      data: pts.map(p => ({ x: p.age, y: p.svPerBooster, name: p.name })),
      backgroundColor: pts.map(p => hue + (lit(p) ? 'ee' : '22')),
      pointRadius: pts.map(p => anySel && state.selectedProducts.has(p.name) ? 8 : anySel ? 4 : 6),
      pointBorderColor: pts.map(p => anySel && state.selectedProducts.has(p.name) ? COLOR.axis : 'transparent'),
      pointBorderWidth: pts.map(p => anySel && state.selectedProducts.has(p.name) ? 1.5 : 0),
      pointHoverRadius: 8
    };
  }).filter(d => d.data.length);

  // Overlay the fitted "expected value for age" line (the whole-catalogue age
  // trend — kept global so it's a stable reference even when a type is filtered).
  const scatterFit = state.ageFit;
  if (scatterFit && pool.length) {
    const xs = pool.map(p => p.age);
    const xmin = Math.min(...xs), xmax = Math.max(...xs);
    datasets.push({
      type: 'line',
      label: 'Expected (age fit)',
      data: [{ x: xmin, y: scatterFit.a + scatterFit.b * xmin },
             { x: xmax, y: scatterFit.a + scatterFit.b * xmax }],
      borderColor: 'rgba(255,255,255,0.4)',
      borderDash: [6, 5],
      borderWidth: 1.5,
      pointRadius: 0,
      pointHoverRadius: 0,
      fill: false,
      order: 1
    });
  }

  if (scatterChart) scatterChart.destroy();
  scatterChart = new Chart(document.getElementById('scatter-chart'), {
    type: 'scatter',
    data: { datasets },
    options: {
      responsive: true,
      // Clicking a plotted product opens its drill-down (the age-fit line's
      // points carry no name, so clicking the line does nothing).
      onClick: (evt, _els, chart) => {
        const hit = chart.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, false);
        if (!hit.length) return;
        const d = chart.data.datasets[hit[0].datasetIndex].data[hit[0].index];
        if (d && d.name) openDrill(d.name);
      },
      onHover: (evt, _els, chart) => {
        const hit = chart.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, false);
        const over = hit.length && chart.data.datasets[hit[0].datasetIndex].data[hit[0].index]?.name;
        evt.native.target.style.cursor = over ? 'pointer' : 'default';
      },
      plugins: {
        legend: { labels: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, boxWidth: 10 } },
        tooltip: {
          callbacks: {
            label: ctx => {
              const d = ctx.raw;
              if (!d || d.name === undefined) return ' Expected value (age-fit line)';
              return ` ${d.name}: Age ${d.x.toFixed(1)}yr, ${d.y.toFixed(0)}× booster cost`;
            }
          }
        }
      },
      scales: {
        x: { title: { display: true, text: 'Age (years)', color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 } } },
        y: { title: { display: true, text: 'SV / Booster (× booster cost)', color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 }, callback: v => Math.round(v) + '×' } }
      }
    }
  });
}

// ============================================================
// SV/BOOSTER TREND CHART
// ============================================================

// Derive the exact divisor per product from the products array itself:
// divisor = setVal / svPerBooster — guarantees chart values match the table exactly
let svbDivisor = {};
state.products.forEach(p => {
  if (p.setVal && p.svPerBooster) svbDivisor[p.name] = p.setVal / p.svPerBooster;
});

// Short product label for chart legends/chips (drops the product-type suffix).
function shortName(name) {
  return name.replace(' Booster Box','').replace(' Booster Bundle','').replace(' Elite Trainer Box','').replace(' ETB','');
}

// SV/Booster over time for one product: setVal[i] ÷ the product's latest
// price-per-booster (svbDivisor), so the series moves with set value and matches
// the board's svPerBooster exactly. Shared by product lines and set roll-ups.
function svbSeries(name) {
  const h = state.historicalData[name];
  const divisor = svbDivisor[name];
  if (!h || !divisor) return [];
  return h.setVal.map(sv => sv != null ? parseFloat((sv / divisor).toFixed(2)) : null);
}

function svbYScale() {
  return {
    y: {
      grid: { color: 'rgba(255,255,255,0.05)' },
      ticks: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, callback: v => v.toFixed(0) + '×' },
      title: { display: true, text: 'SV / Booster (× booster cost)', color: COLOR.muted, font: { family: 'DM Mono', size: 9 } }
    }
  };
}

// §08 Trend Over Time — SV/Booster; product and set roll-up use the same metric
// (directly comparable across BOX/ETB/BUNDLE), so a set line is the mean of its
// members' SV/Booster series.
const cmpSvb = createCompareView({
  canvasId: 'ratio-chart', rangeKey: 'svb', modeId: 'svb-mode', addId: 'svb-add', chipsId: 'svb-chips',
  defaultKey: 'Surging Sparks Booster Box',
  productLine: svbSeries,
  setMemberLine: svbSeries,
  productScale: () => svbYScale(),
  setScale: () => svbYScale(),
  tooltip: ctx => ` ${ctx.dataset.label}: ${ctx.parsed.y != null ? ctx.parsed.y.toFixed(1) : '—'}× booster cost`,
  afterBody: items => {
    const v = items[0]?.parsed?.y;
    if (v == null) return '';
    // No icon here: Chart.js tooltips are drawn on canvas, so the words carry it.
    if (v >= 30) return ['', 'Strong value vs booster cost'];
    if (v >= 15) return ['', 'Decent value — worth watching'];
    return ['', 'Low value vs booster cost'];
  }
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
function applyTypeFilter() {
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
// XLSX LOADER
// ============================================================

// ── helpers ──────────────────────────────────────────────────
function col(row, ...candidates) {
  for (const c of candidates) {
    if (row[c] !== undefined && row[c] !== null && row[c] !== '') return row[c];
  }
  return null;
}

function isValidDate(str) {
  const d = new Date(str);
  return !isNaN(d.getTime());
}

// Booster count derived from Type — no user input needed (BOX 36, ETB 9, BUNDLE 6)
// boostersFromType() and deriveProducts() now live in metrics.js (imported
// above), shared with the Supabase loader and the unit tests.

// ── main validator + parser ───────────────────────────────────
function parseXlsx(arrayBuffer) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: true });
  const errors = [];

  // ════════════════════════════════════════
  // Sheet 1: Summary
  // ════════════════════════════════════════
  if (!wb.Sheets['Summary']) {
    errors.push('Missing sheet named "Summary" — check sheet tab name is exactly "Summary"');
  }
  if (!wb.Sheets['Historical Data']) {
    errors.push('Missing sheet named "Historical Data" — check sheet tab name is exactly "Historical Data"');
  }
  if (errors.length) throw new Error(errors.join('||'));

  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Summary'], { defval: null });
  if (!rows.length) errors.push('Summary sheet has no data rows');
  if (errors.length) throw new Error(errors.join('||'));

  const seenNames = new Set();
  const newProducts = [];

  rows.forEach((row, i) => {
    const rowNum = i + 2;
    const name     = col(row, 'Product');
    const type     = col(row, 'Type');
    const rawRelease = col(row, 'Release Date');
    const rawPacks   = col(row, 'Packs');
    const pfx = `Summary row ${rowNum}`;

    // Name
    if (!name || String(name).trim() === '')
      errors.push(`${pfx}: missing Product name`);
    else if (seenNames.has(name))
      errors.push(`${pfx}: duplicate Product name "${name}" — each product must appear only once`);
    else seenNames.add(name);

    const label = name ? `"${name}"` : `row ${rowNum}`;

    // Type
    if (!type)
      errors.push(`Summary ${label}: missing Type — must be one of ${PRODUCT_TYPE_CODES.join(', ')}`);
    else if (!PRODUCT_TYPE_CODES.includes(String(type).toUpperCase()))
      errors.push(`Summary ${label}: invalid Type "${type}" — must be exactly one of ${PRODUCT_TYPE_CODES.join(', ')}`);

    // Release date
    if (!rawRelease)
      errors.push(`Summary ${label}: missing Release Date`);
    else {
      const releaseStr = rawRelease instanceof Date
        ? rawRelease.toISOString().slice(0,10)
        : String(rawRelease);
      if (!isValidDate(releaseStr))
        errors.push(`Summary ${label}: Release Date "${rawRelease}" is not a valid date`);
    }

    // Packs (optional) — a per-product override of the type's default booster
    // count; required for a variable-pack COLLECTION. A positive whole number.
    let packs = null;
    if (rawPacks != null && String(rawPacks).trim() !== '') {
      packs = Number(rawPacks);
      if (!Number.isInteger(packs) || packs < 1)
        errors.push(`Summary ${label}: Packs "${rawPacks}" must be a whole number ≥ 1`);
    } else if (String(type).toUpperCase() === 'COLLECTION') {
      errors.push(`Summary ${label}: a COLLECTION needs a Packs value (its pack count varies)`);
    }

    if (errors.length === 0) {
      const releaseStr = rawRelease instanceof Date
        ? rawRelease.toISOString().slice(0,10)
        : String(rawRelease);
      newProducts.push({
        name: String(name).trim(),
        type: String(type).toUpperCase(),
        release: releaseStr,
        // Optional per-product pack override (variable-pack COLLECTION); null =
        // use the type default in deriveProducts.
        packs,
        // Promo value is a per-snapshot column in Historical Data now (it moves
        // over time), read below — not a static Summary field.
        // boosters read from Historical Data below
        boosters: null,
        age: null, price: null, setVal: null,
        pricePerBooster: null, svPerBooster: null,
        ageWeight: null, score: null
      });
    }
  });

  // ════════════════════════════════════════
  // Sheet 2: Historical Data
  // ════════════════════════════════════════
  const histRows = XLSX.utils.sheet_to_json(wb.Sheets['Historical Data'], { defval: null });
  if (!histRows.length) errors.push('Historical Data sheet has no data rows');

  // Stop early if Summary errors — no point cross-checking
  if (errors.length) throw new Error(errors.join('||'));

  const histMap  = {};
  const dateSet  = [];
  const histNames = new Set();

  histRows.forEach((row, i) => {
    const rowNum = i + 2;
    const name   = col(row, 'Product');
    const date   = col(row, 'Snapshot Date', 'Date');
    const price  = col(row, 'Price (€)', 'Price');
    const sv     = col(row, 'Set Value (€)', 'Set Value');
    // Promo Value (€) — optional per-snapshot column: the bundled promo card's
    // own value on that date (it moves over time), subtracted from price for the
    // pack economics. Blank = none.
    const promo  = col(row, 'Promo Value (€)', 'Promo Value');

    if (!name && !date) return; // skip fully blank rows

    if (!name) { errors.push(`Historical Data row ${rowNum}: missing Product name`); return; }
    if (!date) { errors.push(`Historical Data row ${rowNum}: missing Snapshot Date for "${name}"`); return; }

    // Price, Set Value and Promo Value: if present must be non-negative
    if (price !== null && (isNaN(parseFloat(price)) || parseFloat(price) < 0))
      errors.push(`Historical Data row ${rowNum} ("${name}"): Price must be a non-negative number (got "${price}")`);
    if (sv !== null && (isNaN(parseFloat(sv)) || parseFloat(sv) < 0))
      errors.push(`Historical Data row ${rowNum} ("${name}"): Set Value must be a non-negative number (got "${sv}")`);
    if (promo !== null && (isNaN(parseFloat(promo)) || parseFloat(promo) < 0))
      errors.push(`Historical Data row ${rowNum} ("${name}"): Promo Value must be a non-negative number (got "${promo}")`);

    histNames.add(String(name).trim());

    if (!histMap[name]) histMap[name] = {};
    const dateStr = formatISO(date);
    if (!histMap[name][dateStr]) histMap[name][dateStr] = { price: null, setVal: null, promo: null };
    if (price !== null) histMap[name][dateStr].price  = parseFloat(price);
    if (sv    !== null) histMap[name][dateStr].setVal = parseFloat(sv);
    if (promo !== null) histMap[name][dateStr].promo  = parseFloat(promo);
    if (!dateSet.includes(dateStr)) dateSet.push(dateStr);
  });

  // Cross-check: every Summary product should have at least one history row
  seenNames.forEach(name => {
    if (!histNames.has(name))
      errors.push(`"${name}" is in Summary but has no rows in Historical Data`);
  });

  // Cross-check: warn about history rows for unknown products
  histNames.forEach(name => {
    if (!seenNames.has(name))
      errors.push(`Historical Data contains "${name}" which does not exist in Summary`);
  });

  // Stop if any errors accumulated
  if (errors.length) throw new Error(errors.join('||'));

  // Chronological order, not sheet-row order: histDates must be ascending so
  // "latest = last index" holds, snapshotGaps() reads real gaps, and the
  // time-axis charts draw left-to-right. ISO YYYY-MM-DD sorts lexicographically.
  // (The Supabase loader already sorts; the hardcoded fallback is authored sorted.)
  dateSet.sort();

  // ── Build aligned historical arrays ──
  const newHistoricalData = {};
  Object.entries(histMap).forEach(([name, byDate]) => {
    newHistoricalData[name] = {
      price:  dateSet.map(d => byDate[d]?.price  ?? null),
      setVal: dateSet.map(d => byDate[d]?.setVal ?? null),
      promo:  dateSet.map(d => byDate[d]?.promo  ?? null),
    };
  });

  // ── Derive all calculated fields from static inputs + latest hist snapshot ──
  deriveProducts(newProducts, newHistoricalData).forEach(e => errors.push(e));

  if (errors.length) throw new Error(errors.join('||'));

  // ── Sheet 3: Links (optional) ──
  const newLinks = {};
  if (wb.Sheets['Links']) {
    const linkRows = XLSX.utils.sheet_to_json(wb.Sheets['Links'], { defval: null });
    linkRows.forEach(row => {
      const name = col(row, 'Product');
      const url  = col(row, 'URL', 'Cardmarket URL', 'Link');
      if (name && url && String(url).startsWith('http')) {
        newLinks[String(name).trim()] = String(url).trim();
      }
    });
  }

  return { newProducts, newHistoricalData, newHistDates: dateSet, newLinks };
}

function applyNewData({ newProducts, newHistoricalData, newHistDates, newLinks }) {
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

function setDataSource(source, why) {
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
function setStatus(elId, msg, isError) {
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
// PORTFOLIO (signed-in only)
// ============================================================
// `holdings` (product name → { quantity, costBasis }) is the user's private
// portfolio, loaded from Supabase. Unrealised P&L per holding is
// (latest tracked price − cost basis) × quantity — derived here, never stored.

function portfolioRows() {
  return Object.entries(state.holdings).map(([name, h]) => {
    const p    = state.products.find(pp => pp.name === name);
    const now  = p && p.price != null ? p.price : null;   // latest whole-unit price
    const qty  = Number(h.quantity)  || 0;
    const cost = Number(h.costBasis) || 0;
    const costValue = cost * qty;
    const curValue  = now != null ? now * qty : null;
    const pnl       = curValue != null ? curValue - costValue : null;
    const pnlPct    = (now != null && cost > 0) ? (now - cost) / cost : null;
    return { name, type: p ? p.type : null, qty, cost, now, costValue, curValue, pnl, pnlPct,
      fairGap: p ? p.fairGap : null };
  }).sort((a, b) => (b.curValue ?? 0) - (a.curValue ?? 0));
}

// Fill the searchable product picker's datalist (typeahead options). The <input>
// keeps whatever the user has typed; we only rebuild the suggestion list.
// Holdings are sealed products; loose packs are reference-only.
function populatePortfolioSelect() {
  const list = document.getElementById('portfolio-product-options');
  if (!list) return;
  list.innerHTML = '';
  analysisProducts().forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.name;
    list.appendChild(opt);
  });
}

// Populate the global display-currency picker with € plus any currencies we
// have a live rate for (falls back to €-only if the FX fetch failed).
// Fill the Era scope filter from the eras actually present in the data (newest
// first — groupEras is ERAS-ordered and drops empty eras), preserving the current
// selection across data reloads. Built with textContent (not escHtml, which is
// declared after INIT and would be in the temporal dead zone when INIT calls this).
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

function refreshFacetCounts() {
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
function updateFilterChrome() {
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
// keeps the original name as the data-load entry point (INIT / applyNewData call
// it) — it also drops a still-selected era/set that left the data.
function populateEraFilter() { refreshFacetCounts(); }

// ── The advanced-facet disclosure ────────────────────────────
function setMoreFilters(open) {
  state.showMoreFilters = open;
  const row = document.getElementById('advanced-filters');
  const btn = document.getElementById('more-filters-btn');
  if (row) row.hidden = !open;
  if (btn) btn.setAttribute('aria-expanded', open ? 'true' : 'false');
}

// Read a range <input> as a number, or null when blank/invalid (an open end).
function readRange(id) {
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

function resetFilters() {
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
function loadSavedViews() {
  try { const v = JSON.parse(localStorage.getItem(SAVED_VIEWS_KEY)); return Array.isArray(v) ? v : []; }
  catch { return []; }
}
function persistSavedViews(views) {
  try { localStorage.setItem(SAVED_VIEWS_KEY, JSON.stringify(views)); } catch (_) {}
}
function captureView(name) {
  return { name, type: state.activeType, era: state.activeEra, set: state.activeSet, verdict: state.verdictFilter,
           priceMin: state.priceMin, priceMax: state.priceMax, ageMin: state.ageMin, ageMax: state.ageMax, sort: state.sortKey, search: state.searchTerm, lens: state.boardLens };
}
function renderSavedViews() {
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
function applyView(v) {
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

function populateCurrencySelect() {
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

// Persist the chosen currency to the user's own settings row (best-effort;
// per-user via RLS, mirrors persistHolding). No-op when signed out.
async function persistCurrency() {
  if (!state.sbUser) return;
  const { error } = await state.sbClient.from('user_settings')
    .upsert({ user_id: state.sbUser.id, currency: state.displayCurrency }, { onConflict: 'user_id' });
  if (error) setStatus('portfolio-status', 'Currency not saved: ' + error.message, true);
}

function renderPortfolio() {
  const grid = document.getElementById('portfolio-cards');
  const summaryEl = document.getElementById('portfolio-summary');
  if (!grid || !summaryEl) return;
  populatePortfolioSelect();

  const rows = portfolioRows();
  const totalCost = rows.reduce((s, r) => s + r.costValue, 0);
  const totalNow  = rows.reduce((s, r) => s + (r.curValue ?? 0), 0);
  const totalPnl  = totalNow - totalCost;
  const totalPct  = totalCost > 0 ? totalPnl / totalCost : null;

  // Trailing 7d/30d change of the whole basket's value, date-windowed like the
  // momentum table (percentages are FX-neutral, so no currency conversion).
  const valChg = portfolioValueChange(state.holdings, state.historicalData, state.histDates);
  const chgSpan = v => v == null
    ? '<span style="color:var(--muted)">—</span>'
    : `<span style="color:${pnlColor(v)}">${withSign(fmt(Math.abs(v), 1) + '%', v)}</span>`;

  // Realised P&L across every recorded sale (lifetime) — shown even when all
  // holdings are closed, so a fully-sold portfolio still reports its result.
  const realised = realisedPnL(state.sales);
  const holdingTiles = rows.length ? `
    <div class="portfolio-tile"><div class="lbl">Cost basis</div><div class="val">${money(totalCost)}</div></div>
    <div class="portfolio-tile">
      <div class="lbl">Current value</div>
      <div class="val">${money(totalNow)}</div>
      <div class="sub" style="color:var(--muted)">1d ${chgSpan(valChg.change1d)} · 7d ${chgSpan(valChg.change7d)} · 30d ${chgSpan(valChg.change30d)}</div>
    </div>
    <div class="portfolio-tile">
      <div class="lbl">Unrealised Profit & Loss</div>
      <div class="val" style="color:${pnlColor(totalPnl)}">${withSign(money(Math.abs(totalPnl)), totalPnl)}</div>
      <div class="sub" style="color:${pnlColor(totalPnl)}">${totalPct != null ? withSign((Math.abs(totalPct) * 100).toFixed(1) + '%', totalPnl) : '—'}</div>
    </div>` : '';
  // Realised Profit & Loss is a permanent summary tile (shown whenever the
  // summary is — i.e. any holdings or sales), reading €0 until the first sale.
  const realisedTile = (rows.length || state.sales.length) ? `
    <div class="portfolio-tile">
      <div class="lbl">Realised Profit & Loss</div>
      <div class="val" style="color:${pnlColor(realised.realised)}">${withSign(money(Math.abs(realised.realised)), realised.realised)}</div>
      <div class="sub" style="color:var(--muted)">${state.sales.length ? `${realised.units} unit${realised.units === 1 ? '' : 's'} sold` : 'no sales yet'}</div>
    </div>` : '';
  summaryEl.style.display = (rows.length || state.sales.length) ? '' : 'none';
  summaryEl.innerHTML = holdingTiles + realisedTile;

  // A large portfolio would push Concentration / Alerts / Transaction Log off
  // the screen, so by default the Holdings list leads with a condensed "Most
  // Valuable" list of the top few (rows are already value-sorted). "View all"
  // expands to the full card grid; only condensed when there are more than
  // MOST_VALUABLE_N holdings (below that the condensed list == the full one).
  const condensed = rows.length > MOST_VALUABLE_N && !state.portfolioShowAll;
  grid.classList.toggle('mv-collapsed', condensed);
  if (!rows.length) {
    grid.innerHTML = `<div class="portfolio-empty">No holdings yet — search a product, enter quantity and the price you paid, then “Add”.</div>`;
  } else if (condensed) {
    grid.innerHTML = mostValuableList(rows);
  } else {
    grid.innerHTML = rows.map(r => holdingCard(r)).join('')
      + (rows.length > MOST_VALUABLE_N
          ? `<button type="button" class="board-more-btn mv-toggle" data-show="0">Show most valuable only ▴</button>`
          : '');
  }

  fillHoldingLogos();
  grid.querySelectorAll('.row-open').forEach(btn =>
    btn.addEventListener('click', () => openDrill(btn.dataset.product)));
  grid.querySelectorAll('.portfolio-edit-btn').forEach(btn =>
    btn.addEventListener('click', () => startPortfolioEdit(btn.dataset.product)));
  grid.querySelectorAll('.portfolio-remove-btn').forEach(btn =>
    btn.addEventListener('click', () => removeHolding(btn.dataset.product)));
  grid.querySelectorAll('.portfolio-sell-btn').forEach(btn =>
    btn.addEventListener('click', () => startPortfolioSell(btn.dataset.product)));
  const mvToggle = grid.querySelector('.mv-toggle');
  if (mvToggle) mvToggle.addEventListener('click', () => {
    state.portfolioShowAll = mvToggle.dataset.show === '1';
    renderPortfolio();
  });

  renderPortfolioValueChart();
  renderBalancer(rows);
  renderLedger();
}

// One holding card. The value is the hero figure; P&L is coloured beside it; a
// fair-price chip ties the position to the app's north star (only when the fit
// is trusted — a chip on an ignored fair price would mislead). The name opens
// the drill-down (same as every other product surface); edit/remove reuse the
// existing buttons/wiring.
function holdingCard(r) {
  const col = r.pnl != null ? pnlColor(r.pnl) : 'var(--muted)';
  const chip = (fairPriceTrusted() && r.fairGap != null)
    ? `<span class="holding-chip" style="color:${r.fairGap < 0 ? 'var(--accent4)' : r.fairGap > 0 ? 'var(--accent2)' : 'var(--muted)'}">${
        r.fairGap === 0 ? 'at fair' : `${Math.abs(r.fairGap)}% ${r.fairGap < 0 ? 'under' : 'over'} fair`}</span>`
    : '';
  // Trailing 1d/7d/30d price change (date-windowed). Value change == price change
  // since quantity is constant. Each is `—` until its window is covered.
  const m = computeMomentum(r.name);
  const chgCol = v => v == null ? 'var(--muted)' : v > 0.05 ? 'var(--accent4)' : v < -0.05 ? 'var(--accent2)' : 'var(--muted)';
  const seg = (lbl, v) => `<span><span class="mom-lbl">${lbl}</span> <span style="color:${chgCol(v)}">${v == null ? '—' : (v > 0 ? '+' : '') + fmt(v, 1) + '%'}</span></span>`;
  const momStrip = `<div class="holding-mom">${seg('1d', m?.change1d)}${seg('7d', m?.change7d)}${seg('30d', m?.change30d)}</div>`;
  return `
    <article class="holding-card">
      <img class="holding-logo" data-product="${r.name}" alt="" hidden>
      <div class="holding-top">
        <div class="holding-id">
          <button type="button" class="row-open holding-name" data-product="${r.name}" aria-haspopup="dialog" title="${r.name}">${r.name}</button>
          ${typeBadge(r.type)}
        </div>
        ${chip}
      </div>
      <div class="holding-figures">
        <div>
          <div class="holding-lbl">Value</div>
          <div class="holding-value">${r.curValue != null ? money(r.curValue) : '—'}</div>
        </div>
        <div class="holding-pnl" style="color:${col}">
          <div class="holding-pnl-num">${r.pnl != null ? withSign(money(Math.abs(r.pnl)), r.pnl) : '—'}</div>
          <div class="holding-pnl-pct">${r.pnlPct != null ? withSign((Math.abs(r.pnlPct) * 100).toFixed(1) + '%', r.pnl) : ''}</div>
        </div>
      </div>
      ${momStrip}
      <div class="holding-foot">
        <span class="holding-meta">${r.qty} × ${r.now != null ? money(r.now) : '—'} · cost ${money(r.cost)}/u</span>
        <span class="holding-actions">
          <button class="portfolio-sell-btn" data-product="${r.name}" aria-label="Record a sale of ${r.name}">Sell</button>
          <button class="portfolio-edit-btn" data-product="${r.name}" aria-label="Edit ${r.name}"><svg class="icon" aria-hidden="true"><use href="#i-entry"/></svg></button>
          <button class="portfolio-remove-btn" data-product="${r.name}" aria-label="Remove ${r.name}">✕</button>
        </span>
      </div>
    </article>`;
}

// The condensed "Most Valuable" list — the top MOST_VALUABLE_N holdings by
// current value (rows arrive value-sorted), each a drill-down row showing name,
// type, current value and P&L%. Reuses the .row-open hook (so the shared
// querySelectorAll('.row-open') wiring opens the drill-down) and pnlColor for
// the same colour meaning as the full cards. Footer button expands to the grid.
function mostValuableList(rows) {
  const items = rows.slice(0, MOST_VALUABLE_N).map(r => {
    const col = r.pnl != null ? pnlColor(r.pnl) : 'var(--muted)';
    const gain = r.pnlPct != null
      ? `<span class="mv-gain" style="color:${col}">${withSign((Math.abs(r.pnlPct) * 100).toFixed(1) + '%', r.pnl)}</span>`
      : `<span class="mv-gain" style="color:var(--muted)">—</span>`;
    return `
    <button type="button" class="row-open mv-row" data-product="${r.name}" aria-haspopup="dialog" title="${r.name}">
      <span class="mv-id">
        <span class="mv-name">${r.name}</span>
        <span class="mv-sub">${typeLabel(r.type)}</span>
      </span>
      <span class="mv-fig">
        <span class="mv-value">${r.curValue != null ? money(r.curValue) : '—'}</span>
        ${gain}
      </span>
    </button>`;
  }).join('');
  return `<div class="mv-head">Most valuable</div><div class="mv-list">${items}</div>` +
    `<button type="button" class="board-more-btn mv-toggle" data-show="1">View all ${rows.length} holdings ▾</button>`;
}

// Best-effort set logos on the holding cards — same TCGdex source and name
// resolution as the drill-down (ensureSetLogos + setLogoKey). Each card's <img>
// starts hidden and is un-hidden only on a successful load, so an unmatched,
// offline or blocked logo just leaves the name + type badge (never a broken
// image). Re-run on every render; the once-per-session cache makes it cheap.
function fillHoldingLogos() {
  const grid = document.getElementById('portfolio-cards');
  if (!grid) return;
  ensureSetLogos().then(map => {
    grid.querySelectorAll('.holding-logo').forEach(img => {
      const name = img.dataset.product;
      const base = name && map[setLogoKey(name)];
      if (!base) return;                                 // unmatched → text identity
      img.onload  = () => { img.hidden = false; };
      img.onerror = () => { img.hidden = true; };
      img.alt = name.replace(SET_LOGO_SKU_RE, '').trim() + ' set logo';
      img.src = base + '.png';
    });
  });
}

// ── Portfolio value over time (the change chart) ──
// Values the current holdings at every tracked snapshot (portfolioValueSeries)
// and plots that trajectory against the flat cost-basis line, so unrealised P&L
// reads as a trend. Currency-aware via money()/the active FX rate; wired through
// renderPortfolio() so it updates on load, data reload, holding edits and
// currency changes. One Chart.js instance in the destroy-and-recreate pattern.
// True on a phone-width viewport — the full-bleed charts (portfolio value +
// drill-down) drop their axes there so the line reaches the screen edges.
function isNarrowViewport() { return window.matchMedia('(max-width: 680px)').matches; }
// Given a Chart.js `scales` object, hide every scale on a narrow viewport (each
// scale display:false takes no space, so the plot fills the width); pass through
// unchanged on desktop.
function chartAxelessOnMobile(scales) {
  if (!isNarrowViewport()) return scales;
  const out = {};
  for (const k of Object.keys(scales)) out[k] = { ...scales[k], display: false };
  return out;
}

let portfolioValueChart = null;
function renderPortfolioValueChart() {
  const wrap  = document.getElementById('portfolio-value-chart-wrap');
  const empty = document.getElementById('portfolio-value-empty');
  const canvas = document.getElementById('portfolio-value-chart');
  if (!wrap || !empty || !canvas) return;

  const rate = fxRate();
  const valuesEur = portfolioValueSeries(state.holdings, state.historicalData, state.histDates.length);
  const costTotalEur = Object.entries(state.holdings).reduce((s, [, h]) =>
    s + (Number(h.quantity) || 0) * (Number(h.costBasis) || 0), 0);

  // The expand control only makes sense while there is a chart to enlarge.
  const expandBtn = document.querySelector('.chart-expand-btn[data-chart="portfolio"]');
  if (expandBtn) expandBtn.hidden = !valuesEur.length;
  if (!valuesEur.length) {
    wrap.style.display = 'none';
    empty.style.display = '';
    if (portfolioValueChart) { portfolioValueChart.destroy(); portfolioValueChart = null; }
    return;
  }
  wrap.style.display = '';
  empty.style.display = 'none';

  const values = timePoints(valuesEur.map(v => v * rate));
  const costLine = timePoints(state.histDates.map(() => costTotalEur * rate));

  if (portfolioValueChart) portfolioValueChart.destroy();
  portfolioValueChart = new Chart(canvas, {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'Portfolio value',
          data: values,
          borderColor: COLOR.blue, backgroundColor: alpha(COLOR.blue, 0.10),
          // Continuous filled line; a point shows only on hover (Collectr-style).
          tension: 0.4, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.blue, borderWidth: 2, fill: true,
        },
        {
          label: 'Cost basis',
          data: costLine,
          borderColor: COLOR.muted, borderDash: [5, 4], borderWidth: 1.5,
          pointRadius: 0, fill: false,
        },
      ],
    },
    options: {
      responsive: true,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { labels: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, boxWidth: 12 } },
        tooltip: { callbacks: {
          title: timeTooltipTitle,
          label: ctx => ` ${ctx.dataset.label}: ${money(ctx.parsed.y / rate)}`,
          afterBody: items => {
            const pv = items.find(i => i.datasetIndex === 0);
            if (!pv) return '';
            const pnl = (pv.parsed.y / rate) - costTotalEur;
            const pct = costTotalEur > 0 ? (pnl / costTotalEur) * 100 : null;
            const sign = pnl > 0 ? '+' : pnl < 0 ? '−' : '';
            return ['', `Profit & Loss: ${sign}${money(Math.abs(pnl))}${pct != null ? ` (${sign}${Math.abs(pct).toFixed(1)}%)` : ''}`];
          },
        } },
      },
      // On a phone this chart goes edge-to-edge (see the .full-bleed CSS), so the
      // axes are dropped — the line reaches the screen edges and the exact values
      // live in the hover tooltip (the Collectr pattern). Desktop keeps them.
      scales: chartAxelessOnMobile({
        x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, 'portfolio'),
        y: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, callback: v => money(v / rate) },
        },
      }),
    },
  });
}

// ── Portfolio balancer (concentration risk + fair-price rebalance) ──
// Reads the same portfolio rows, groups current value by set / release year /
// product type via the pure concentrationShares(), flags over-exposure, and —
// when over-exposed — lists under-fair-price products in areas you underweight
// (rebalanceSuggestions()). Signed-in, all derived client-side; wired via
// renderPortfolio() so it updates on load, data reload and every holding edit.
function renderBalancer(portfolioRowsArg) {
  const host = document.getElementById('balancer-body');
  if (!host) return;
  const rows = (portfolioRowsArg || portfolioRows()).filter(r => r.curValue != null && r.curValue > 0);
  if (!rows.length) {
    host.innerHTML = `<div class="balancer-empty">Add holdings above to see how your position is spread across sets, release years and product types — and where the next euro would diversify you.</div>`;
    return;
  }

  // Set label per release date (a "set" = products sharing a release).
  const setNameByRelease = {};
  groupSets(state.products).forEach(s => { setNameByRelease[s.release] = s.label; });
  const setNameFor = key => setNameByRelease[key] || key || '—';

  // Enrich each holding with its set key, release-year era and type.
  const enriched = rows.map(r => {
    const p = state.products.find(pp => pp.name === r.name);
    return {
      name: r.name,
      value: r.curValue,
      cost: r.costValue,
      setKey: p ? p.release : '—',
      era: p && p.release ? String(p.release).slice(0, 4) : '—',
      // Bucket by filter category, not raw type, so an ETB and an ETB10 count as
      // the same "product type" for diversification (their pack count differs but
      // their market doesn't). The four categories are valid type codes, so the
      // badge in the rebalance list renders straight from this.
      type: typeCategory(r.type || (p ? p.type : null)) || '—',
    };
  });

  const bySet  = concentrationShares(enriched.map(r => ({ bucket: r.setKey, value: r.value, cost: r.cost })));
  const byEra  = concentrationShares(enriched.map(r => ({ bucket: r.era,    value: r.value, cost: r.cost })));
  const byType = concentrationShares(enriched.map(r => ({ bucket: r.type,   value: r.value, cost: r.cost })));

  // Each group leads with its top CONC_TOP_N buckets (already value-sorted, so
  // any over-exposed bucket — the highest-share ones — is always shown) and a
  // per-group toggle expands the rest, keeping the section short on a wide
  // portfolio. Over-exposed buckets beyond the cap are surfaced in the count.
  const groupHtml = (title, res, labelFor, key) => {
    const all = res.buckets;
    const expanded = state.balancerShowAll[key];
    const shown = expanded ? all : all.slice(0, CONC_TOP_N);
    const rowsHtml = shown.map(b => {
      const label = labelFor ? labelFor(b.bucket) : b.bucket;
      const pct = (b.valueShare * 100);
      return `<div class="conc-row${b.over ? ' over' : ''}">
          <div class="conc-head">
            <span class="conc-name" title="${label}">${label}${b.over ? ' ⚠' : ''}</span>
            <span class="conc-pct">${pct.toFixed(0)}%</span>
          </div>
          <div class="conc-bar"><div class="conc-fill" style="width:${Math.max(2, pct).toFixed(1)}%"></div></div>
        </div>`;
    }).join('');
    const moreBtn = all.length > CONC_TOP_N
      ? `<button type="button" class="board-more-btn conc-more" data-conc="${key}">${
          expanded ? `Show top ${CONC_TOP_N} ▴` : `Show all ${all.length} ▾`}</button>`
      : '';
    return `<div class="conc-group"><h4>${title}</h4>${rowsHtml}${moreBtn}</div>`;
  };

  // Headline concentration flag from the most-concentrated set.
  const topSet = bySet.buckets.find(b => b.over);
  const flag = topSet
    ? `<div class="balancer-flag">⚠ ${(topSet.valueShare * 100).toFixed(0)}% of your value rides on <strong>${setNameFor(topSet.bucket)}</strong> — a dip in one set would hit the whole position hard.</div>`
    : `<div class="balancer-flag ok">Well spread — no single set is over ${(OVER_EXPOSED_SHARE * 100).toFixed(0)}% of your value.</div>`;

  // Rebalance shortlist: under-fair-price products in sets/types you're not
  // over-exposed to, unheld sets first. Excludes over-exposed buckets.
  const trusted   = fairPriceTrusted();
  const overSets  = new Set(bySet.buckets.filter(b => b.over).map(b => b.bucket));
  const overTypes = new Set(byType.buckets.filter(b => b.over).map(b => b.bucket));
  const heldSets  = new Set(enriched.map(r => r.setKey));
  const suggestions = rebalanceSuggestions(
    analysisProducts().map(p => ({ name: p.name, type: typeCategory(p.type), setKey: p.release, fairGap: p.fairGap, fairTrusted: trusted })),
    { overSets, overTypes, heldSets, limit: 5 }
  );

  const suggestHtml = suggestions.length
    ? suggestions.map(s => `
        <div class="suggest-item">
          ${typeBadge(s.type)}
          <span class="suggest-name" title="${s.name}">${s.name}</span>
          <span class="suggest-set">${setNameFor(s.setKey)}${s.newSet ? ' · new set' : ''}</span>
          <span class="suggest-gap">${Math.abs(s.fairGap)}% under fair</span>
        </div>`).join('')
    : `<div class="balancer-note">No under-fair-price buys in sets you underweight right now${trusted ? '' : ' — the age fit is currently too weak to trust the fair price'}.</div>`;

  host.innerHTML = `
    ${flag}
    <div class="balancer-grid">
      ${groupHtml('By set', bySet, setNameFor, 'set')}
      ${groupHtml('By release year', byEra, null, 'era')}
      ${groupHtml('By product type', byType, null, 'type')}
    </div>
    <div class="balancer-suggest">
      <h4>Rebalance — next-euro shortlist</h4>
      ${suggestHtml}
    </div>`;

  host.querySelectorAll('.conc-more').forEach(btn => btn.addEventListener('click', () => {
    state.balancerShowAll[btn.dataset.conc] = !state.balancerShowAll[btn.dataset.conc];
    renderBalancer();
  }));
}

// Load a holding into the editor to correct its exact quantity / cost.
function startPortfolioEdit(name) {
  const h = state.holdings[name];
  if (!h) return;
  state.portfolioEditName = name;
  const sel = document.getElementById('portfolio-product-select');
  sel.value = name; sel.disabled = true;
  document.getElementById('portfolio-qty').value  = h.quantity;
  document.getElementById('portfolio-cost').value = h.costBasis;
  document.getElementById('portfolio-add-btn').textContent = '✓ Save changes';
  document.getElementById('portfolio-cancel-btn').style.display = '';
  document.getElementById('portfolio-qty').focus();
}

function exitPortfolioEdit() {
  state.portfolioEditName = null;
  state.portfolioSellName = null;
  const sel = document.getElementById('portfolio-product-select');
  if (sel) sel.disabled = false;
  const qtyEl = document.getElementById('portfolio-qty');
  const costEl = document.getElementById('portfolio-cost');
  qtyEl.value = ''; costEl.value = '';
  // Restore the add/buy-more labelling (sell mode repurposes these fields).
  qtyEl.placeholder = 'Qty'; qtyEl.setAttribute('aria-label', 'Quantity held');
  costEl.placeholder = '€ / unit'; costEl.setAttribute('aria-label', 'Cost basis per unit');
  document.getElementById('portfolio-add-btn').textContent = '+ Add';
  document.getElementById('portfolio-cancel-btn').style.display = 'none';
  document.getElementById('portfolio-editor-error').style.display = 'none';
}

// Load a holding into the editor in SELL mode: the same fields, relabelled —
// quantity to sell + sale price per unit. Commit records a disposal and draws
// the holding down (see commitSale).
function startPortfolioSell(name) {
  const h = state.holdings[name];
  if (!h) return;
  state.portfolioEditName = null;
  state.portfolioSellName = name;
  const sel = document.getElementById('portfolio-product-select');
  sel.value = name; sel.disabled = true;
  const qtyEl = document.getElementById('portfolio-qty');
  const costEl = document.getElementById('portfolio-cost');
  qtyEl.value = h.quantity;
  qtyEl.placeholder = 'Qty to sell'; qtyEl.setAttribute('aria-label', `Quantity of ${name} to sell`);
  costEl.value = '';
  costEl.placeholder = 'Sale € / unit'; costEl.setAttribute('aria-label', `Sale price per unit for ${name}`);
  document.getElementById('portfolio-add-btn').textContent = '✓ Record sale';
  document.getElementById('portfolio-cancel-btn').style.display = '';
  costEl.focus();
}

// Primary editor action. Sell mode → record a disposal (commitSale). Edit mode →
// override the holding's exact values. Otherwise "buy more" → add the quantity
// and blend cost basis to a weighted average (creating the holding if it's new).
// Auto-saves the affected row.
function commitHolding() {
  if (state.portfolioSellName) { commitSale(); return; }
  const sel    = document.getElementById('portfolio-product-select');
  const qtyEl  = document.getElementById('portfolio-qty');
  const costEl = document.getElementById('portfolio-cost');
  const errEl  = document.getElementById('portfolio-editor-error');
  const editing = state.portfolioEditName;
  const name = editing || sel.value.trim();
  const qty  = parseFloat(qtyEl.value);
  const cost = parseFloat(costEl.value);
  const errs = [];
  if (!name)                                     errs.push('Pick a product.');
  else if (!editing && !analysisProducts().some(p => p.name === name))
                                                 errs.push('Pick a product from the list.');
  if (isNaN(qty)  || qty  <= 0)  errs.push('Quantity must be a positive number.');
  if (isNaN(cost) || cost < 0)   errs.push('Cost must be a non-negative number.');
  if (errs.length) { errEl.textContent = errs.join(' '); errEl.style.display = 'block'; return; }
  errEl.style.display = 'none';

  if (editing) {
    // Edit-in-place is a correction, not a buy event, so it does NOT append to the
    // purchases log — the ledger records real buys/sells, and holdings stays the
    // source of truth for the current position (the deliberate boundary of the
    // parallel-log model). Only the aggregate is overridden.
    state.holdings[name] = { quantity: qty, costBasis: cost };  // override exact
    exitPortfolioEdit();
  } else {
    const ex = state.holdings[name];
    if (ex) {
      const totalQty = ex.quantity + qty;
      const blended  = totalQty > 0 ? (ex.quantity * ex.costBasis + qty * cost) / totalQty : cost;
      state.holdings[name] = { quantity: totalQty, costBasis: round2(blended) };
    } else {
      state.holdings[name] = { quantity: qty, costBasis: cost };
    }
    // Record the buy as its own ledger event (append-only) — the buy half the
    // blended holding above would otherwise lose.
    const purchase = {
      id: (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2),
      name, quantity: qty, unitPrice: round2(cost),
      boughtOn: new Date().toISOString().slice(0, 10),
    };
    state.purchases.push(purchase);
    persistPurchase(purchase);
    sel.value = ''; qtyEl.value = ''; costEl.value = '';
  }
  renderPortfolio();
  persistHolding(name);
}

function removeHolding(name) {
  delete state.holdings[name];
  if (state.portfolioEditName === name) exitPortfolioEdit();
  renderPortfolio();
  deleteHoldingRow(name);
}

// ── Auto-save: one row at a time (upsert on change, delete on remove). RLS
// scopes every row to auth.uid(), so this only ever touches the caller's rows.
async function persistHolding(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  const h  = state.holdings[name];
  if (!id || !h) return;
  const { error } = await state.sbClient.from('holdings')
    .upsert({ user_id: state.sbUser.id, product_id: id, quantity: h.quantity, cost_basis: h.costBasis },
            { onConflict: 'user_id,product_id' });
  setStatus('portfolio-status', error ? '✕ Save failed: ' + error.message : '✓ Saved', !!error);
}
async function deleteHoldingRow(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  if (!id) return;
  const { error } = await state.sbClient.from('holdings').delete()
    .eq('user_id', state.sbUser.id).eq('product_id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// ── Sales / disposals (realised P&L) ──
// Record a disposal at the holding's current weighted-average cost basis, then
// draw the holding down (remove it when fully sold). The cost basis of the
// remainder is unchanged — a partial sale doesn't move the weighted average.
function commitSale() {
  const name    = state.portfolioSellName;
  const h       = state.holdings[name];
  const qtyEl   = document.getElementById('portfolio-qty');
  const priceEl = document.getElementById('portfolio-cost');   // repurposed: sale price
  const errEl   = document.getElementById('portfolio-editor-error');
  if (!h) { exitPortfolioEdit(); return; }
  const qty   = parseFloat(qtyEl.value);
  const price = parseFloat(priceEl.value);
  const errs = [];
  if (isNaN(qty) || qty <= 0)        errs.push('Quantity must be a positive number.');
  else if (qty > h.quantity)         errs.push(`You only hold ${h.quantity}.`);
  if (isNaN(price) || price < 0)     errs.push('Sale price must be a non-negative number.');
  if (errs.length) { errEl.textContent = errs.join(' '); errEl.style.display = 'block'; return; }
  errEl.style.display = 'none';

  const sale = {
    id: (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : 's-' + Date.now() + '-' + Math.random().toString(36).slice(2),
    name, quantity: qty, salePrice: round2(price), costBasis: h.costBasis,
    soldOn: new Date().toISOString().slice(0, 10),
  };
  state.sales.push(sale);
  persistSale(sale);

  const remaining = round2(h.quantity - qty);
  if (remaining > 0) { state.holdings[name] = { quantity: remaining, costBasis: h.costBasis }; persistHolding(name); }
  else               { delete state.holdings[name]; deleteHoldingRow(name); }

  exitPortfolioEdit();
  renderPortfolio();
}

function removeSale(id) {
  const i = state.sales.findIndex(s => s.id === id);
  if (i < 0) return;
  state.sales.splice(i, 1);
  renderPortfolio();
  deleteSaleRow(id);
}

async function persistSale(sale) {
  if (!state.sbUser) return;
  const pid = state.sbProductIds[sale.name];
  if (!pid) return;
  const { error } = await state.sbClient.from('sales').insert({
    id: sale.id, user_id: state.sbUser.id, product_id: pid,
    quantity: sale.quantity, sale_price: sale.salePrice, cost_basis: sale.costBasis, sold_on: sale.soldOn,
  });
  setStatus('portfolio-status', error ? '✕ Sale save failed: ' + error.message : '✓ Sale recorded', !!error);
}
async function deleteSaleRow(id) {
  if (!state.sbUser) return;
  const { error } = await state.sbClient.from('sales').delete().eq('user_id', state.sbUser.id).eq('id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// ── Purchases / buy events (the buy half of the Transaction Log) ──
// Append-only, mirroring sales. A buy-more pushes a row here (commitHolding);
// removePurchase drops just that ledger line (it does NOT touch the holding —
// the log is a record beside the aggregate, not its source of truth).
function removePurchase(id) {
  const i = state.purchases.findIndex(p => p.id === id);
  if (i < 0) return;
  state.purchases.splice(i, 1);
  renderPortfolio();
  deletePurchaseRow(id);
}
async function persistPurchase(purchase) {
  if (!state.sbUser) return;
  const pid = state.sbProductIds[purchase.name];
  if (!pid) return;
  const { error } = await state.sbClient.from('purchases').insert({
    id: purchase.id, user_id: state.sbUser.id, product_id: pid,
    quantity: purchase.quantity, unit_price: purchase.unitPrice, bought_on: purchase.boughtOn,
  });
  setStatus('portfolio-status', error ? '✕ Buy save failed: ' + error.message : '✓ Buy recorded', !!error);
}
async function deletePurchaseRow(id) {
  if (!state.sbUser) return;
  const { error } = await state.sbClient.from('purchases').delete().eq('user_id', state.sbUser.id).eq('id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// Latest € price per product (the buy-side mark-to-market basis for the ledger).
function latestPriceByName() {
  const m = {};
  state.products.forEach(p => { if (p.price != null) m[p.name] = p.price; });
  return m;
}

// The Transaction Log — the unified buy/sell history (metrics.js buildLedger).
// A sell shows realised P&L, a buy shows unrealised mark-to-market vs the latest
// price; opening rows (a holding that predates the log) are reconstructed and
// non-removable. Reads `purchases` + `sales`; wired from renderPortfolio().
function renderLedger() {
  const wrap  = document.getElementById('ledger-table-wrap');
  const empty = document.getElementById('ledger-empty');
  const tbody = document.getElementById('ledger-tbody');
  const badge = document.getElementById('ledger-badge');
  if (!tbody) return;
  const all = buildLedger(state.purchases, state.sales, latestPriceByName());
  if (badge) badge.textContent = all.length ? `${all.length} transaction${all.length === 1 ? '' : 's'}` : 'no transactions';
  if (empty) empty.style.display = all.length ? 'none' : '';
  if (wrap)  wrap.style.display  = all.length ? '' : 'none';
  // Lead with the most recent few (already newest-first); "View all" expands.
  const collapsed = all.length > LEDGER_TOP_N && !state.ledgerShowAll;
  const rows = collapsed ? all.slice(0, LEDGER_TOP_N) : all;
  const body = rows.map(e => {
    const typeTxt = e.kind === 'sell' ? 'Sell' : (e.opening ? 'Buy · opening' : 'Buy');
    const pnlCell = e.pnl == null
      ? `<span style="color:var(--muted)">—</span>`
      : `<span style="color:${pnlColor(e.pnl)}">${withSign(money(Math.abs(e.pnl)), e.pnl)}</span>`;
    // Opening rows are a reconstruction of the current holding, so they can't be
    // removed independently (that would desync from the holding).
    const remove = e.opening ? ''
      : `<button class="portfolio-remove-btn ledger-remove-btn" data-id="${e.id}" data-kind="${e.kind}" aria-label="Remove this ${e.kind} of ${e.name}">✕</button>`;
    return `<tr>
      <td>${e.date}</td>
      <td class="product-name" title="${e.name}">${e.name}</td>
      <td>${typeTxt}</td>
      <td class="num">${fmt(e.quantity, 0)}</td>
      <td class="num">${money(e.unitPrice)}</td>
      <td class="num">${pnlCell}</td>
      <td>${remove}</td>
    </tr>`;
  }).join('');
  // A full-width footer toggle in its own row, matching the Holdings/Concentration
  // "show all / show fewer" affordance (.board-more-btn).
  const moreRow = all.length > LEDGER_TOP_N
    ? `<tr class="ledger-more-row"><td colspan="7"><button type="button" class="board-more-btn ledger-toggle" data-show="${state.ledgerShowAll ? '0' : '1'}">${
        state.ledgerShowAll ? `Show recent ${LEDGER_TOP_N} ▴` : `View all ${all.length} transactions ▾`}</button></td></tr>`
    : '';
  tbody.innerHTML = body + moreRow;
  tbody.querySelectorAll('.ledger-remove-btn').forEach(btn =>
    btn.addEventListener('click', () =>
      btn.dataset.kind === 'sell' ? removeSale(btn.dataset.id) : removePurchase(btn.dataset.id)));
  const toggle = tbody.querySelector('.ledger-toggle');
  if (toggle) toggle.addEventListener('click', () => {
    state.ledgerShowAll = toggle.dataset.show === '1';
    renderLedger();
  });
}

// Export the whole ledger as a CSV download — one row per transaction, canonical
// € (everything is stored in €; the display currency is a render-time view). Same
// one-function, client-side pattern as the .xlsx export.
function exportLedgerCsv() {
  const rows = buildLedger(state.purchases, state.sales, latestPriceByName());
  const header = ['Date', 'Type', 'Product', 'Quantity', 'Unit Price (EUR)', 'Cost Basis (EUR)', 'P&L Kind', 'P&L (EUR)'];
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [header.join(',')];
  rows.forEach(e => lines.push([
    e.date,
    e.kind === 'sell' ? 'Sell' : (e.opening ? 'Buy (opening)' : 'Buy'),
    e.name, e.quantity, e.unitPrice, e.costBasis, e.pnlKind,
    e.pnl == null ? '' : round2(e.pnl),
  ].map(esc).join(',')));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'transaction-log.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// Admin-only full-database backup (the free-tier stand-in for Supabase's paid
// PITR). Reads every table the admin's session is allowed to read and downloads
// them as one timestamped JSON. RLS bounds it — deliberately so: it captures the
// shared product data (products/snapshots), the public news feed, the admin's
// own error reports + excluded-singles list, and the admin's OWN portfolio
// (settings/holdings/alerts/sales/purchases). It does NOT include other users'
// private rows (per-user RLS blocks the admin) or the service-role-only
// `cardmarket_expansion_singles` cache (regenerable via Sync catalog). Both
// exclusions are recorded in the file's meta so a restore is never misled about
// what it holds. The complementary weekly service-role Action can capture the
// all-users set unattended.
async function downloadFullBackup() {
  if (!state.sbUser) { setStatus('entry-status', 'Sign in to back up', true); return; }
  const btn = document.getElementById('backup-db-btn');
  try {
    if (btn) btn.disabled = true;
    setStatus('entry-status', 'Building backup…', false);
    // Paginated reads (products/snapshots/news exceed PostgREST's 1000-row cap).
    const page = (table, order) =>
      fetchAllRows(() => state.sbClient.from(table).select('*').order(order, { ascending: true }));
    const results = {
      products:                    await page('products', 'name'),
      snapshots:                   await allSnapshots(),
      news:                        await page('news', 'id'),
      client_errors:               await page('client_errors', 'id'),
      cardmarket_excluded_singles: await page('cardmarket_excluded_singles', 'id_product'),
      user_settings:               await page('user_settings', 'user_id'),
      holdings:                    await page('holdings', 'id'),
      alerts:                      await page('alerts', 'id'),
      sales:                       await page('sales', 'id'),
      purchases:                   await page('purchases', 'id'),
      page_views:                  await page('page_views', 'id'),
    };
    const failed = Object.entries(results).find(([, r]) => r.error);
    if (failed) throw failed[1].error;

    const tables = Object.fromEntries(Object.entries(results).map(([k, r]) => [k, r.data || []]));
    const row_counts = Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length]));
    const backup = {
      meta: {
        app: 'Sealed Analytics',
        format: 'sealed-analytics-backup/v1',
        exported_at: new Date().toISOString(),
        exported_by: state.sbUser.email || state.sbUser.id,
        note: 'Client-side admin backup, bounded by RLS: shared product data + this ' +
              'admin’s own portfolio. Excludes other users’ private rows and the ' +
              'regenerable cardmarket_expansion_singles cache (rebuild via Sync catalog).',
        row_counts,
      },
      tables,
    };
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sealed-analytics-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);

    const total = Object.values(row_counts).reduce((s, n) => s + n, 0);
    setStatus('entry-status', `✓ Backup downloaded · ${total} rows across ${Object.keys(tables).length} tables`, false);
  } catch (e) {
    setStatus('entry-status', `✕ Backup failed: ${e.message || e}`, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

document.getElementById('portfolio-add-btn').addEventListener('click', commitHolding);
document.getElementById('portfolio-cancel-btn').addEventListener('click', exitPortfolioEdit);
document.getElementById('ledger-csv-btn').addEventListener('click', exportLedgerCsv);

// ============================================================
// PRICE ALERTS (signed-in only)
// ============================================================
// `alerts` (product name → { type:'fixed'|'fair', target €|null, pct %|null })
// is the user's private watchlist. A FIXED alert triggers when the latest price
// is at/below its € target; a FAIR alert triggers when the price is at least
// `pct`% below the product's live fair price — which recomputes automatically as
// the age fit moves, something a fixed target can't do. "newly crossed" means
// the previous snapshot was still above the threshold. All derived here.
function alertEntry(name) {
  const a = state.alerts[name];
  if (a == null) return null;
  // Back-compat: a bare number is a legacy fixed € target.
  return typeof a === 'number' ? { type: 'fixed', target: a, pct: null } : a;
}

// The effective € buy-below threshold for either alert type, or null if it
// can't be computed yet (a fair alert on a product with no fair price).
function alertTarget(name) {
  const a = alertEntry(name);
  if (!a) return null;
  if (a.type === 'fair') {
    const p = state.products.find(pp => pp.name === name);
    return p ? fairAlertTarget(p.fairPrice, a.pct) : null;
  }
  return a.target;
}

function alertState(name) {
  const a = alertEntry(name);
  if (!a) return null;
  const target = alertTarget(name);
  const p = state.products.find(pp => pp.name === name);
  const price = p && p.price != null ? p.price : null;
  const hist = state.historicalData[name];
  const past = hist ? hist.price.filter(v => v != null) : [];
  const prev = past.length >= 2 ? past[past.length - 2] : null;
  const triggered    = target != null && price != null && price <= target;
  const newlyCrossed = triggered && prev != null && prev > target;
  return { type: a.type, pct: a.pct, target, price, triggered, newlyCrossed };
}

function triggeredAlertCount() {
  return Object.keys(state.alerts).filter(n => alertState(n)?.triggered).length;
}

// Bell for the All Products board: gold when a target was just crossed, muted
// when the price is still at/below target. Empty when no alert is triggered.
function alertFlag(name) {
  const s = alertState(name);
  if (!s || !s.triggered) return '';
  const color = s.newlyCrossed ? 'var(--accent)' : 'var(--muted)';
  const kind = s.type === 'fair' ? ` (≥${s.pct}% below fair)` : '';
  const title = `Alert: ${money(s.price)} ≤ target ${money(s.target)}${kind}${s.newlyCrossed ? ' (just crossed)' : ''}`;
  return `<span class="buy-flag" role="img" aria-label="${title}" style="color:${color}" title="${title}"><svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg></span>`;
}

// Fill the alert product picker's typeahead datalist (same pattern as the
// Holdings editor). Alerts are for buyable sealed products; loose packs are
// reference-only. The <input> keeps whatever the user typed.
function populateAlertSelect() {
  const list = document.getElementById('alert-product-options');
  if (!list) return;
  list.innerHTML = '';
  analysisProducts().forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.name;
    list.appendChild(opt);
  });
}

function renderAlerts() {
  const tbody = document.getElementById('alerts-tbody');
  const badge = document.getElementById('alerts-badge');
  if (!tbody) return;
  populateAlertSelect();

  const names = Object.keys(state.alerts).sort((a, b) => {
    // Triggered first, then by how far below target (deepest discount on top).
    const sa = alertState(a), sb = alertState(b);
    if (sa.triggered !== sb.triggered) return sa.triggered ? -1 : 1;
    return (a.localeCompare(b));
  });

  const nTrig = triggeredAlertCount();
  if (badge) {
    badge.textContent = names.length
      ? (nTrig ? `${nTrig} triggered` : 'none triggered')
      : 'no alerts';
    badge.style.color = nTrig ? 'var(--accent)' : 'var(--muted)';
  }

  tbody.innerHTML = names.length ? names.map(name => {
    const s = alertState(name);
    const p = state.products.find(pp => pp.name === name);
    const type = p ? p.type : null;
    const status = s.triggered
      ? `<span style="color:var(--accent)"><svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg> ${s.newlyCrossed ? 'just hit' : 'at/below'}</span>`
      : `<span style="color:var(--muted)">watching</span>`;
    const targetLabel = s.type === 'fair'
      ? `≥${s.pct}% below fair${s.target != null ? `<span style="color:var(--muted)"> · ${money(s.target)}</span>` : `<span style="color:var(--muted)"> · —</span>`}`
      : (s.target != null ? money(s.target) : '—');
    return `
      <tr>
        <td class="product-name" title="${name}">${name}</td>
        <td>${typeBadge(type)}</td>
        <td class="num">${s.price != null ? money(s.price) : '—'}</td>
        <td class="num">${targetLabel}</td>
        <td>${status}</td>
        <td style="text-align:center"><button class="portfolio-remove-btn" data-alert="${name}" title="Remove alert">✕</button></td>
      </tr>`;
  }).join('')
    : `<tr><td colspan="6"><div class="portfolio-empty">No alerts yet — pick a product and set a fixed € or fair-price target.</div></td></tr>`;

  tbody.querySelectorAll('.portfolio-remove-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.alert;
      delete state.alerts[name];
      renderAlerts();
      updateTable();       // refresh the board's alert flags
      deleteAlertRow(name); // auto-save
    });
  });
}

// Add or update an alert (fixed € target or % below fair price); auto-saves.
function addOrUpdateAlert() {
  const sel    = document.getElementById('alert-product-select');
  const typeEl = document.getElementById('alert-type');
  const targetEl = document.getElementById('alert-target');
  const errEl  = document.getElementById('alert-editor-error');
  const name   = sel.value.trim();
  const type   = typeEl.value === 'fair' ? 'fair' : 'fixed';
  const val    = parseFloat(targetEl.value);
  const errs = [];
  if (!name) errs.push('Pick a product.');
  else if (!analysisProducts().some(p => p.name === name)) errs.push('Pick a product from the list.');
  if (type === 'fixed') {
    if (isNaN(val) || val < 0) errs.push('Buy-below € must be a non-negative number.');
  } else {
    if (isNaN(val) || val <= 0 || val > 90) errs.push('Percent below fair must be between 0 and 90.');
  }
  if (errs.length) { errEl.textContent = errs.join(' '); errEl.style.display = 'block'; return; }
  errEl.style.display = 'none';
  state.alerts[name] = type === 'fair'
    ? { type: 'fair', target: null, pct: val }
    : { type: 'fixed', target: val, pct: null };
  sel.value = ''; targetEl.value = '';
  renderAlerts();
  updateTable();       // reflect the new flag on the board immediately
  persistAlert(name);  // auto-save
}

// ── Auto-save alerts: one row at a time (upsert on change, delete on remove) ──
async function persistAlert(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  const a = alertEntry(name);
  if (id == null || a == null) return;
  const { error } = await state.sbClient.from('alerts')
    .upsert({ user_id: state.sbUser.id, product_id: id, alert_type: a.type,
              target_price: a.type === 'fixed' ? a.target : null,
              below_pct:    a.type === 'fair'  ? a.pct    : null },
            { onConflict: 'user_id,product_id' });
  setStatus('portfolio-status', error ? '✕ Save failed: ' + error.message : '✓ Saved', !!error);
}
async function deleteAlertRow(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  if (id == null) return;
  const { error } = await state.sbClient.from('alerts').delete()
    .eq('user_id', state.sbUser.id).eq('product_id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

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

// ── Chart zoom: a larger, interactive copy of an analytical chart ──
// The dense scatter / comparison lines are hard to read inline (worst on a
// phone, but the expand button is offered at every width). openChartZoom()
// clones the source Chart.js config into a full-screen dialog and turns on
// pan/zoom *there only* — pinch/wheel to zoom, drag to pan (chartjs-plugin-zoom
// + Hammer), with a Reset control — so inline charts never hijack page scroll.
// The clone shares the read-only data but takes its own dataset objects so the
// two charts' per-chart metadata can't collide, and its click/hover handlers are
// stripped so the enlarged chart never opens a nested overlay.
let zoomChart = null;
let zoomKey = null;
// `range` names the source's chartRange key: a time-series source opens at the
// window it shows inline, and the dialog carries its own range pills. `axes`
// re-shows axes a source hides (the Portfolio chart is axeless on a phone).
// Every chart on the page has an entry — a chart too small to read on a phone
// is what the enlarged view is for.
const ZOOM_SOURCES = {
  scatter:    { chart: () => scatterChart,      title: () => 'Age vs Set Value / Booster' },
  hist:       { chart: () => cmpHist.getChart(), title: () => 'Price History', range: 'hist' },
  svb:        { chart: () => cmpSvb.getChart(),  title: () => 'Set Value / Booster — Trend Over Time', range: 'svb' },
  lens:       { chart: () => boardLensChart,
                title: () => (state.boardLens === 'relative' ? 'Δ vs peers' : '30-day price change') +
                             (state.boardChartMode === 'set' ? ' by set' : ' by product') },
  portfolio:  { chart: () => portfolioValueChart, title: () => 'Portfolio value', range: 'portfolio', axes: true },
  drillPrice: { chart: () => drillPriceChart,
                title: () => `${state.drillProduct || 'Product'} — price history`, range: 'drill' },
  drillSvb:   { chart: () => drillSvbChart,
                title: () => `${state.drillProduct || 'Product'} — SV/Booster`, range: 'drill' },
};

// ── Landscape on a phone ──
// A chart squeezed into a portrait phone is unreadable, so on a narrow portrait
// screen the enlarged view turns landscape until it closes. Two routes:
//  • Native (Android Chrome, installed PWAs): fullscreen the overlay and lock the
//    screen orientation — the real thing, all gestures intact.
//  • Fallback (iOS Safari has no orientation-lock API): the `.zoom-rotated` class
//    rotates the dialog 90° in CSS. Scoped by a portrait media query, so turning
//    the phone physically lands in an ordinary landscape layout. Chart.js maps
//    touches through getBoundingClientRect (which a rotation breaks), so the
//    rotatedEvents plugin remaps them, and pinch/pan stay off while rotated —
//    Hammer would read them on the wrong axes. Range pills still zoom in time.
const ZOOM_PORTRAIT_MQ = matchMedia('(max-width: 680px) and (orientation: portrait)');
let zoomNativeLandscape = false;
const zoomRotated = () =>
  ZOOM_PORTRAIT_MQ.matches && document.getElementById('chart-zoom-modal').classList.contains('zoom-rotated');
const rotatedEvents = {
  id: 'rotatedEvents',
  beforeEvent(chart, args) {
    if (!zoomRotated()) return;
    const e = args.event, n = e.native;
    if (!n) return;
    const t = (n.touches && n.touches[0]) || (n.changedTouches && n.changedTouches[0]) || n;
    if (t.clientX == null) return;
    // The canvas is turned 90° clockwise: screen-down is canvas-right, and
    // screen-left is canvas-down.
    const r = chart.canvas.getBoundingClientRect();
    e.x = t.clientY - r.top;
    e.y = r.right - t.clientX;
    const a = chart.chartArea;
    args.inChartArea = e.x >= a.left && e.x <= a.right && e.y >= a.top && e.y <= a.bottom;
  },
};
function enterZoomLandscape(overlay) {
  if (!ZOOM_PORTRAIT_MQ.matches) return;
  // Rotate first so the chart is built landscape, then try the native route.
  // The class is never removed on a successful lock: the rotation CSS is scoped
  // to a portrait viewport, so it switches itself off only once the screen has
  // *actually* turned (and the media-query listener then rebuilds the chart with
  // gestures on). A lock() that resolves without rotating — headless Chromium
  // does, and so can a device with rotation pinned — keeps the CSS fallback.
  overlay.classList.add('zoom-rotated');
  const lock = screen.orientation && screen.orientation.lock;
  if (!overlay.requestFullscreen || !lock) return;
  overlay.requestFullscreen({ navigationUI: 'hide' })
    .then(() => screen.orientation.lock('landscape'))
    .then(() => { zoomNativeLandscape = true; })
    .catch(() => { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); });
}
function exitZoomLandscape(overlay) {
  overlay.classList.remove('zoom-rotated');
  if (zoomNativeLandscape) {
    zoomNativeLandscape = false;
    try { screen.orientation.unlock(); } catch {}
  }
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
}
// Leaving native fullscreen (the Android back gesture) closes the view with it.
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && zoomNativeLandscape) closeChartZoom();
});
// Turning the phone while the view is open flips between the rotated and the
// plain layout — rebuild so pinch/pan follow.
ZOOM_PORTRAIT_MQ.addEventListener('change', () => { if (zoomChart) rebuildZoomChart(); });

function openChartZoom(key) {
  const src = ZOOM_SOURCES[key];
  const chart = src && src.chart();
  if (!chart) return;
  zoomKey = key;
  document.getElementById('chart-zoom-title').textContent = src.title();
  const pills = document.querySelector('.range-pills[data-range="zoom"]');
  pills.hidden = !src.range;
  if (src.range) { state.chartRange.zoom = state.chartRange[src.range]; syncRangePills('zoom'); }
  const overlay = document.getElementById('chart-zoom-modal');
  openOverlay('chart-zoom-modal');
  enterZoomLandscape(overlay);
  rebuildZoomChart();
}
// (Re)build the enlarged clone from the source chart — on open, on a range
// change inside the dialog, and on a rotation (a rebuild, not an options tweak:
// the zoom plugin pins its 'original' limits on first use, so the window must be
// baked in).
function rebuildZoomChart() {
  const src = zoomKey && ZOOM_SOURCES[zoomKey];
  const chart = src && src.chart();
  if (zoomChart) { zoomChart.destroy(); zoomChart = null; }
  if (!chart) return;
  const cfg = chart.config;
  const rotated = zoomRotated();
  document.querySelector('#chart-zoom-modal .chart-zoom-hint').textContent = rotated
    ? 'Tap the chart to read a value'
    : 'Scroll or pinch to zoom · drag to pan';
  // Copy each scale so the clone's range can't write through to the source.
  const scales = {};
  for (const [id, sc] of Object.entries(cfg.options.scales || {})) {
    scales[id] = { ...sc };
    if (src.axes) delete scales[id].display;
  }
  if (src.range && scales.x) {
    const b = rangeBounds(state.chartRange.zoom);
    scales.x.min = b.min; scales.x.max = b.max;
  }
  const options = {
    ...cfg.options,
    scales,
    responsive: true,
    maintainAspectRatio: false,
    onClick: null, onHover: null,
    plugins: {
      ...cfg.options.plugins,
      zoom: {
        zoom: { wheel: { enabled: !rotated }, pinch: { enabled: !rotated }, mode: 'xy' },
        pan:  { enabled: !rotated, mode: 'xy' },
        // Never let a pan/zoom expose axis space beyond the data — these charts
        // hold no negative prices/values, and empty margin (or a negative axis)
        // just reads as confusing. Both axes are pinned to their original extent,
        // so you can zoom in freely but not out past where the data actually is.
        limits: {
          x: { min: 'original', max: 'original' },
          y: { min: 'original', max: 'original' },
        },
      },
    },
  };
  zoomChart = new Chart(document.getElementById('chart-zoom-canvas').getContext('2d'), {
    type: cfg.type,
    data: { labels: cfg.data.labels, datasets: cfg.data.datasets.map(d => ({ ...d })) },
    options,
    plugins: [rotatedEvents],
  });
}
function closeChartZoom() {
  if (zoomChart) { zoomChart.destroy(); zoomChart = null; }
  zoomKey = null;
  exitZoomLandscape(document.getElementById('chart-zoom-modal'));
  closeOverlay('chart-zoom-modal');
}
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

// ============================================================
// SCENARIO EXPLORER
// ============================================================

function initScenario() {
  const p = state.products.find(p => p.name === state.scenarioProduct);
  if (!p) return;

  const svSlider = document.getElementById('sv-slider');
  const priceSlider = document.getElementById('price-slider');

  // Set ranges: 0 to 3× current value
  const svMax = Math.round(p.setVal * 3 / 10) * 10;
  const priceMax = Math.round(p.price * 3 / 5) * 5;

  svSlider.min = 0; svSlider.max = svMax; svSlider.value = p.setVal;
  priceSlider.min = 0; priceSlider.max = priceMax; priceSlider.value = p.price;

  document.getElementById('sv-min-label').textContent = money(0);
  document.getElementById('sv-max-label').textContent = money(svMax);
  document.getElementById('sv-base-label').textContent = money(p.setVal) + ' (current)';
  document.getElementById('price-min-label').textContent = money(0);
  document.getElementById('price-max-label').textContent = money(priceMax);
  document.getElementById('price-base-label').textContent = money(p.price) + ' (current)';

  updateScenario();
}

function updateScenario() {
  const p = state.products.find(pr => pr.name === state.scenarioProduct);
  if (!p) return;

  const svVal    = parseFloat(document.getElementById('sv-slider').value);
  const priceVal = parseFloat(document.getElementById('price-slider').value);

  document.getElementById('sv-display').textContent    = money(svVal);
  document.getElementById('price-display').textContent = money(priceVal);

  // The what-if math lives in metrics.js (scenarioOutcome) — same formulas as
  // deriveProducts, applied to the slider values.
  const out = scenarioOutcome(p, svVal, priceVal);
  const newSVB     = out.svPerBooster;
  const newScore   = out.score;
  const svbDelta   = out.svbDelta;
  const scoreDelta = out.scoreDelta;

  const maxSVB   = 400;
  const maxScore = 300;

  const fmtDelta = (d, dec=1) => {
    const sign = d >= 0 ? '+' : '';
    const col  = d >= 0 ? 'var(--accent4)' : 'var(--accent2)';
    return `<span style="color:${col}">${sign}${d.toFixed(dec)}</span>`;
  };

  // SV / Booster
  document.getElementById('out-svb').textContent = newSVB > 0 ? newSVB.toFixed(1) + '×' : '—';
  document.getElementById('out-svb-delta').innerHTML = Math.abs(svbDelta) > 0.05
    ? fmtDelta(svbDelta) + ' vs current'
    : '<span style="color:var(--muted)">no change</span>';
  document.getElementById('out-svb-bar').style.width = Math.min(100, (newSVB / maxSVB) * 100) + '%';

  // Weighted Score
  document.getElementById('out-score').textContent = newScore > 0 ? newScore.toFixed(1) : '—';
  document.getElementById('out-score-delta').innerHTML = Math.abs(scoreDelta) > 0.05
    ? fmtDelta(scoreDelta) + ' vs current'
    : '<span style="color:var(--muted)">no change</span>';
  document.getElementById('out-score-bar').style.width = Math.min(100, (newScore / maxScore) * 100) + '%';

  // Signal — the bucket comes from scenarioOutcome; only presentation here.
  const SIGNAL_UI = {
    'strong-buy': { text: 'Strong Buy — excellent score at this price',    color: 'var(--accent4)', border: alpha(COLOR.green, 0.3) },
    'watch':      { text: 'Watch — decent value, monitor for further drops', color: 'var(--accent)',  border: alpha(COLOR.gold, 0.3) },
    'neutral':    { text: 'Neutral — average value at this price point',   color: 'var(--accent3)', border: alpha(COLOR.blue, 0.3) },
    'avoid':      { text: 'Avoid — low value relative to cost',            color: 'var(--accent2)', border: alpha(COLOR.red, 0.3) },
  };
  const sig = document.getElementById('out-signal');
  const ui = SIGNAL_UI[out.signal];
  if (!ui) {
    sig.textContent = '—'; sig.style.color = 'var(--muted)'; sig.style.borderColor = 'var(--border)';
  } else {
    // innerHTML so the dot can be an icon: it inherits sig.style.color below,
    // which is the one thing the coloured-circle emoji could never do.
    sig.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-dot"/></svg> ' + ui.text;
    sig.style.color = ui.color; sig.style.borderColor = ui.border;
  }
}

// ── Product drill-down close wiring ──
// Backdrop click and Escape are handled centrally by the modal-dialog block
// above (which also restores focus to the board row that opened this).
document.getElementById('drill-close').addEventListener('click', closeDrill);

// ============================================================
// TAB SWITCHING
// ============================================================
// The tab bar is an ARIA tablist: selection is mirrored into aria-selected and
// a roving tabindex (only the selected tab is a tab stop; ←/→ move between
// them), which is what lets a keyboard user reach the panes at all.
// Scoped to `.tab-bar .tab-btn` deliberately — two CTA buttons on the Welcome
// tab reuse .tab-btn for styling, carry no data-tab, and just forward a click
// to the real tab; treating them as tabs would blank the whole tab state.
const tabButtons = [...document.querySelectorAll('.tab-bar .tab-btn')];

function activateTab(btn, focusIt) {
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

// Parse the Data Entry promo cell (a comma/space-separated list) into a de-duped
// array of positive integer idProducts. Mirrors normPromoIds() in
// scripts/cardmarket-lib.mjs (the Node module can't be imported into the browser).
function parsePromoIds(raw) {
  const out = [];
  String(raw ?? '').split(/[,\s]+/).forEach(tok => {
    const n = parseInt(tok, 10);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  });
  return out;
}
// The promo cell's display value for a product — its buffered ids joined for the
// text input (empty string when none).
function promoIdsField(name) {
  const v = state.productPromoCmIds[name];
  return Array.isArray(v) ? v.join(', ') : '';
}

function todayLabel() {
  return formatISO(new Date());
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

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

function getLastHistSnapshot(name) {
  const h = state.historicalData[name];
  if (!h) return { price: null, setVal: null };
  const prices = h.price.filter(v => v != null);
  const svs    = h.setVal.filter(v => v != null);
  return {
    price:  prices.length ? prices[prices.length - 1] : null,
    setVal: svs.length   ? svs[svs.length - 1]       : null,
  };
}

// Newest snapshot date in the data. histDates are ISO (YYYY-MM-DD), so a
// lexicographic max is chronological.
function latestSnapshotDate() {
  if (!state.histDates.length) return null;
  return state.histDates.reduce((a, b) => (b > a ? b : a));
}

// The data is entered by hand on a monthly cadence, so flag when the newest
// snapshot is stale — the header date is the product's honesty about freshness.
const STALE_DAYS = 30; // ~1 month

function updateLastUpdated() {
  const dateEl = document.getElementById('last-update-date');
  const wrapEl = document.getElementById('last-update-wrap');
  const noteEl = document.getElementById('last-update-stale');
  if (!dateEl || !wrapEl || !noteEl) return;

  const iso = latestSnapshotDate();
  if (!iso) {
    dateEl.textContent = '—';
    wrapEl.classList.remove('stale');
    noteEl.textContent = '';
    return;
  }

  const d = new Date(iso);
  dateEl.textContent = d.toLocaleDateString('en-SE', { year: 'numeric', month: 'long', day: 'numeric' });

  const days  = Math.floor((Date.now() - d.getTime()) / 86400000);
  const stale = days > STALE_DAYS;
  wrapEl.classList.toggle('stale', stale);
  noteEl.textContent = stale ? `⚠ ${days} days old` : '';
}

function initEntryTab() {
  // Set date display
  const label = todayLabel();
  document.getElementById('entry-date-text').textContent = 'Today: ' + label;

  // Set default snapshot label
  const snapInput = document.getElementById('snapshot-label');
  if (!snapInput.value) snapInput.value = label;

  // Set default release date on add form
  const relInput = document.getElementById('new-product-release');
  if (!relInput.value) relInput.value = todayISO();

  renderEntryTable();
}

// A monthly move larger than this vs the last snapshot is worth a second look
// before it becomes a wrong buy/sell signal — a nudge to confirm, not a block.
const ENTRY_DELTA_WARN = 0.30; // 30%

// Signed fractional change of a candidate value vs the product's last snapshot
// for that field, or null when there's no usable baseline to compare against.
function entryDeltaPct(name, field, val) {
  if (val == null || isNaN(val) || val < 0) return null;
  const last = getLastHistSnapshot(name);
  const base = field === 'price' ? last.price : last.setVal;
  if (base == null || base <= 0) return null;
  return (val - base) / base;
}

// A swing this large vs the last snapshot almost certainly isn't a real monthly
// move — it's a fat-finger or a stray-scroll (the 0.01 bug). Unlike the 30%
// inline nudge, this one interrupts the save with an explicit confirm.
const ENTRY_DELTA_BLOCK = 0.80; // 80%

// Scan the pending entries for implausible values and, if any, make the user
// confirm before they reach the DB. Catches both huge deltas vs the last
// snapshot and a suspiciously tiny price with no baseline to compare against.
// Returns true to proceed, false to abort the save/export.
function confirmSuspiciousEntries(action) {
  const suspicious = [];
  Object.entries(state.entryData).forEach(([name, d]) => {
    ['price', 'setVal'].forEach(field => {
      const val = d[field];
      if (val == null || isNaN(val) || val < 0) return;
      const last = getLastHistSnapshot(name);
      const base = field === 'price' ? last.price : last.setVal;
      const label = field === 'price' ? 'price' : 'set value';
      const pct = entryDeltaPct(name, field, val);
      if (pct != null && Math.abs(pct) >= ENTRY_DELTA_BLOCK) {
        suspicious.push(`• ${name} — ${label} ${base} → ${val} (${pct > 0 ? '+' : '−'}${Math.round(Math.abs(pct) * 100)}%)`);
      } else if (pct == null && field === 'price' && val > 0 && val < 1) {
        // No baseline, but a sub-€1 box/ETB/bundle price is implausible.
        suspicious.push(`• ${name} — ${label} ${val} (implausibly low)`);
      }
    });
  });
  if (!suspicious.length) return true;
  return confirm(
    `${suspicious.length} entered value(s) look implausible — a likely fat-finger or stray scroll:\n\n` +
    suspicious.join('\n') +
    `\n\n${action} anyway?`
  );
}

// Reflect the delta warning on one entry input and its sibling note. A large
// swing gets a gold caution (not the red error state) — the value may be right,
// it just deserves a glance.
function applyEntryDeltaWarning(input) {
  const note = input.parentElement.querySelector('.entry-delta');
  const raw  = input.value !== '' ? parseFloat(input.value) : null;
  const pct  = entryDeltaPct(input.dataset.product, input.dataset.field, raw);
  const over = pct != null && Math.abs(pct) >= ENTRY_DELTA_WARN && !input.classList.contains('error');
  input.classList.toggle('warn', over);
  if (note) {
    note.textContent = over
      ? `${pct > 0 ? '▲' : '▼'} ${pct > 0 ? '+' : '−'}${Math.round(Math.abs(pct) * 100)}% vs last`
      : '';
  }
}

// Data-quality warnings above the entry table: silently skipped months in the
// snapshot cadence, and products whose SV/Booster is far off their set
// siblings (a likely wrong Type). Advisory only — the math lives in metrics.js
// (snapshotGaps/typeOutliers) and is mirrored in the workbook validator.
function renderEntryQuality() {
  const box = document.getElementById('entry-quality');
  if (!box) return;
  const lines = [];
  snapshotGaps(state.histDates).forEach(g => {
    lines.push(`⚠ ${g.days} days between snapshots ${g.from} → ${g.to} — a month may have been skipped`);
  });
  typeOutliers(state.products).forEach(o => {
    lines.push(`⚠ ${o.name}: SV/Booster ${fmt(o.svPerBooster, 1)}× vs ${fmt(o.peerMedian, 1)}× for its set — check its Type (${o.type})`);
  });
  // Thin-liquidity prices that aren't already under manual control (price-locked):
  // the automated price diverges from the market average, so it wants a look.
  const thin = state.products.filter(p => state.productPriceRef[p.name]?.lowLiq && !state.productLocked[p.name]).map(p => p.name);
  if (thin.length) {
    lines.push(`⚠ ${thin.length} thin-liquidity price${thin.length > 1 ? 's' : ''} (trend far from the market average) — review, and lock a manual price if the automated one looks wrong: ${thin.join(', ')}`);
  }
  box.innerHTML = lines.map(l => `<div class="q-line">${l}</div>`).join('');
  box.classList.toggle('has-warnings', lines.length > 0);
}

function renderEntryTable() {
  renderEntryQuality();
  const tbody = document.getElementById('entry-tbody');
  tbody.innerHTML = '';

  // Combine existing products + pending new ones
  const allProducts = [
    ...state.products,
    ...state.pendingProducts.filter(p => !state.products.find(ep => ep.name === p.name))
  ];

  allProducts.forEach(p => {
    const last = getLastHistSnapshot(p.name);
    const saved = state.entryData[p.name] || {};

    const url = state.productUrls[p.name] || '';
    const isPending = !!state.pendingProducts.find(pp => pp.name === p.name);
    const locked = !!state.productLocked[p.name];
    const ref = state.productPriceRef[p.name];
    // Thin-liquidity note: the automated price (trend, shown as Last Price) is
    // unreliable when it diverges from the average. Show the spread so the admin
    // can judge and, if needed, lock a manual price.
    const thinNote = (ref && ref.lowLiq)
      ? `<div class="entry-thin"><span class="thin-flag" role="img" aria-label="Thin liquidity: the automated price may be unreliable">⚠ thin</span>${
          ref.avg != null ? ` · avg €${ref.avg.toLocaleString('de-DE')}` : ''}${
          ref.low != null ? ` · low €${ref.low.toLocaleString('de-DE')}` : ''}</div>`
      : '';
    const tr = document.createElement('tr');
    if (locked) tr.classList.add('row-locked');
    tr.innerHTML = `
      <td style="width:60px; text-align:center;" class="url-cell" data-product="${p.name}">
        ${url
          ? `<div style="display:flex; align-items:center; justify-content:center; gap:8px; line-height:1;">
              <a href="${url}" target="_blank" rel="noopener noreferrer"
                title="Open link in new tab&#10;${url}"
                class="url-link-btn"
                style="color:var(--accent3); font-size: var(--display-xs); text-decoration:none; line-height:1; cursor:pointer;"><svg class="icon" aria-hidden="true"><use href="#i-link"/></svg></a>
              <button class="url-edit-btn" type="button" data-product="${p.name}"
                title="Edit link" aria-label="Edit the Cardmarket link for ${p.name}"
                style="background:none; border:none; color:var(--muted); font-size: var(--text-md);
                       cursor:pointer; line-height:1; padding:2px; border-radius:4px; transition:color 0.15s;"><svg class="icon" aria-hidden="true"><use href="#i-entry"/></svg></button>
            </div>`
          : `<button class="url-edit-btn" type="button" data-product="${p.name}"
              title="Add Cardmarket link" aria-label="Add a Cardmarket link for ${p.name}"
              style="background:none; border:none; color:var(--muted); font-size: var(--text-md);
                     cursor:pointer; font-family:'DM Mono',monospace; padding:2px 4px;
                     border-radius:4px; transition:color 0.15s;">+ link</button>`}
      </td>
      <td style="width:90px;">
        <input class="entry-input cmid-input" type="number" min="0" step="1" placeholder="id"
          aria-label="${p.name} — Cardmarket product ID"
          data-product="${p.name}"
          value="${state.productCmIds[p.name] != null ? state.productCmIds[p.name] : ''}">
      </td>
      <td style="width:90px;">
        <input class="entry-input expid-input" type="number" min="0" step="1" placeholder="exp"
          aria-label="${p.name} — Cardmarket expansion ID"
          data-product="${p.name}"
          value="${state.productExpIds[p.name] != null ? state.productExpIds[p.name] : ''}">
      </td>
      <td style="width:90px;">
        <input class="entry-input promo-input" type="text" placeholder="id, id…"
          aria-label="${p.name} — promo card Cardmarket product ID(s), comma-separated (fetched daily, combined value excluded from pack value)"
          data-product="${p.name}"
          value="${promoIdsField(p.name)}">
      </td>
      <td class="entry-product-name" title="${p.name}">${p.name}</td>
      <td>${typeBadge(p.type)}</td>
      <td style="width:70px;">
        <input class="entry-input packs-input" type="number" min="1" step="1" placeholder="${boostersFromType(p.type) ?? ''}"
          aria-label="${p.name} — packs per unit (overrides the type default)"
          data-product="${p.name}"
          value="${state.productPacks[p.name] != null ? state.productPacks[p.name] : ''}">
      </td>
      <td class="entry-last-price">${last.price != null ? '€' + last.price.toLocaleString('de-DE') : '—'}${thinNote}</td>
      <td class="entry-last-price">${last.setVal != null ? '€' + last.setVal.toLocaleString('de-DE') : '—'}</td>
      <td>
        <input class="entry-input ${saved.price != null ? 'filled' : ''}"
          type="number" min="0" step="0.01" placeholder="price"
          aria-label="${p.name} — new price"
          data-product="${p.name}" data-field="price"
          value="${saved.price != null ? saved.price : ''}">
        <div class="entry-delta"></div>
      </td>
      <td>
        <input class="entry-input ${saved.setVal != null ? 'filled' : ''}"
          type="number" min="0" step="0.01" placeholder="set value"
          aria-label="${p.name} — new set value"
          data-product="${p.name}" data-field="setVal"
          value="${saved.setVal != null ? saved.setVal : ''}">
        <div class="entry-delta"></div>
      </td>
      <td>
        ${isPending
          ? `<button class="remove-row-btn" type="button" data-product="${p.name}" title="Remove new product" aria-label="Remove the new product ${p.name}">✕</button>`
          : `<button class="lock-btn${locked ? ' is-locked' : ''}" type="button" data-product="${p.name}"
              aria-pressed="${locked}"
              title="${locked ? 'Price locked — the daily job won’t overwrite it; enter it by hand' : 'Lock this price — set it manually, and the daily job won’t overwrite it'}"
              aria-label="${locked ? p.name + ' — price locked (manual); click to unlock' : p.name + ' — lock price for manual entry'}">
              <svg class="icon" aria-hidden="true"><use href="#i-lock"/></svg></button>`}
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Wire up input events (price / set value cells carry data-field; the CM ID
  // cell is handled separately below).
  tbody.querySelectorAll('.entry-input[data-field]').forEach(input => {
    input.addEventListener('input', e => {
      const name  = e.target.dataset.product;
      const field = e.target.dataset.field;
      const val   = e.target.value !== '' ? parseFloat(e.target.value) : null;
      if (!state.entryData[name]) state.entryData[name] = {};
      state.entryData[name][field] = val;
      e.target.classList.toggle('filled', val != null && val >= 0);
      e.target.classList.toggle('error', e.target.value !== '' && (isNaN(val) || val < 0));
      applyEntryDeltaWarning(e.target);
      updateEntryProgress();
    });
    // Enter moves down the same column, so a whole column can be typed without
    // reaching for the mouse (Shift+Enter goes back up).
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const col  = [...tbody.querySelectorAll(`.entry-input[data-field="${e.target.dataset.field}"]`)];
      const next = col[col.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
      if (next) { next.focus(); next.select(); }
    });
    // Paste a copied column (e.g. from a spreadsheet) to fill straight down from
    // this cell. A single value falls through to the normal paste.
    input.addEventListener('paste', e => bulkPasteColumn(e, input, tbody));
    // Reflect the warning for any value already present (e.g. loaded from cloud).
    applyEntryDeltaWarning(input);
  });

  // Cardmarket product ID cell — edits the productCmIds map (saved to cloud with
  // the rest of Data Entry). Integer id or blank.
  tbody.querySelectorAll('.cmid-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const raw = e.target.value.trim();
      if (raw === '') delete state.productCmIds[name];
      else state.productCmIds[name] = parseInt(raw, 10);
    });
  });

  // Cardmarket expansion ID cell — edits the productExpIds map. Integer id or blank.
  tbody.querySelectorAll('.expid-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const raw = e.target.value.trim();
      if (raw === '') delete state.productExpIds[name];
      else state.productExpIds[name] = parseInt(raw, 10);
    });
  });

  // Packs cell — edits the productPacks map (saved to products.packs). A positive
  // integer overrides the type's default booster count (variable-pack COLLECTION);
  // blank = use the type default. Applied on Save to cloud, then re-derived.
  tbody.querySelectorAll('.packs-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const raw = e.target.value.trim();
      if (raw === '') delete state.productPacks[name];
      else state.productPacks[name] = parseInt(raw, 10);
    });
  });

  // Promo CM ID cell — edits the productPromoCmIds map (saved to
  // products.cardmarket_promo_product_ids). A comma-separated list of integer
  // idProducts, or blank (= no promo). The daily job fetches each card's avg30
  // and stores their SUM in snapshots.promo_value.
  tbody.querySelectorAll('.promo-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const ids = parsePromoIds(e.target.value);
      if (ids.length) state.productPromoCmIds[name] = ids;
      else delete state.productPromoCmIds[name];
    });
  });

  // Price-lock toggle — when locked, the daily job leaves this product's price
  // to the admin's manual entry. Buffered like the rest of Data Entry; the change
  // is applied on Save to cloud.
  tbody.querySelectorAll('.lock-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      const name = e.currentTarget.dataset.product;
      if (state.productLocked[name]) delete state.productLocked[name];
      else state.productLocked[name] = true;
      setStatus('entry-status', `${state.productLocked[name] ? '🔒 Locked' : '🔓 Unlocked'} ${name} — Save to cloud to apply`, false);
      renderEntryTable();
    });
  });

  // Wire up URL edit buttons ("+ link" and the ✎ edit affordance).
  // The 🔗 itself is a plain anchor so it navigates to the product page.
  tbody.querySelectorAll('.url-edit-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const name = btn.dataset.product;
      openUrlEditor(name);
    });
  });

  // Wire up remove buttons
  tbody.querySelectorAll('.remove-row-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      const name = e.target.dataset.product;
      state.pendingProducts = state.pendingProducts.filter(p => p.name !== name);
      delete state.entryData[name];
      renderEntryTable();
    });
  });

  updateEntryProgress();
}

function openUrlEditor(productName) {
  const cell = document.querySelector(`.url-cell[data-product="${CSS.escape(productName)}"]`);
  if (!cell) return;
  // Don't double-open
  if (cell.querySelector('.url-inline-input')) return;

  const current = state.productUrls[productName] || '';
  cell.innerHTML = `
    <div style="display:flex; align-items:center; gap:4px; min-width:220px;">
      <input class="entry-input url-inline-input" type="url" aria-label="Cardmarket URL"
        value="${current}"
        placeholder="https://www.cardmarket.com/..."
        style="font-size: var(--text-sm); padding:4px 6px; min-width:0; flex:1;">
      <button class="url-save-btn" title="Save"
        style="background:var(--accent); border:none; border-radius:4px;
               color:#000; font-size: var(--text-md); padding:4px 8px; cursor:pointer;
               font-family:'DM Mono',monospace; white-space:nowrap;">✓</button>
      <button class="url-cancel-btn" title="Cancel"
        style="background:none; border:1px solid var(--border); border-radius:4px;
               color:var(--muted); font-size: var(--text-md); padding:4px 6px; cursor:pointer;">✕</button>
    </div>
  `;

  const input = cell.querySelector('.url-inline-input');
  input.focus();
  input.select();

  const save = () => {
    const val = input.value.trim();
    if (val) state.productUrls[productName] = val;
    else delete state.productUrls[productName];
    renderEntryTable();
  };

  cell.querySelector('.url-save-btn').addEventListener('click', save);
  cell.querySelector('.url-cancel-btn').addEventListener('click', () => renderEntryTable());
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter')  save();
    if (e.key === 'Escape') renderEntryTable();
  });
}

// Products still missing a New Price and/or New Set Value this session — the
// basis for both the progress badge and the "did I fill everything?" check.
function entryAllProducts() {
  return [
    ...state.products,
    ...state.pendingProducts.filter(p => !state.products.find(ep => ep.name === p.name))
  ];
}
function entryMissingCount() {
  return entryAllProducts().filter(p => {
    const d = state.entryData[p.name];
    return !(d && d.price != null && d.setVal != null);
  }).length;
}

function updateEntryProgress() {
  const total   = entryAllProducts().length;
  const filled  = total - entryMissingCount();
  const el = document.getElementById('entry-progress');
  el.classList.toggle('incomplete', filled < total);
  el.innerHTML = filled === total && total > 0
    ? `✓ all <span>${total}</span> filled`
    : `<span>${filled}</span> / ${total} filled`;
  const nextBtn = document.getElementById('entry-next-empty-btn');
  if (nextBtn) nextBtn.disabled = filled === total;
}

// Fill every empty New Price / New Set Value with the product's last snapshot
// value, so the monthly pass becomes "edit what moved" instead of retyping the
// whole board. Existing entries are left as-is.
function prefillFromLast() {
  entryAllProducts().forEach(p => {
    const last = getLastHistSnapshot(p.name);
    const d = state.entryData[p.name] || (state.entryData[p.name] = {});
    if (d.price  == null && last.price  != null) d.price  = last.price;
    if (d.setVal == null && last.setVal != null) d.setVal = last.setVal;
  });
  renderEntryTable();
  setStatus('analysis-status', '⤵ Pre-filled empty cells with last month’s values — edit what changed', false);
}

// Focus the first entry input (top-to-bottom, price then set value) whose
// product still has a gap, and scroll it into view.
function focusNextEmpty() {
  const tbody = document.getElementById('entry-tbody');
  const rows  = [...tbody.querySelectorAll('tr')];
  for (const tr of rows) {
    const inputs = [...tr.querySelectorAll('.entry-input')];
    const gap = inputs.find(i => i.value === '');
    if (gap) {
      gap.scrollIntoView({ block: 'center', behavior: 'smooth' });
      gap.focus();
      return;
    }
  }
}

// Parse one pasted cell into a number, tolerating currency symbols and both
// European (1.234,56) and US (1,234.56) thousands/decimal conventions.
function parseEntryNumber(raw) {
  let s = String(raw).replace(/[^0-9.,-]/g, '');
  if (!s) return null;
  const hasDot = s.includes('.'), hasComma = s.includes(',');
  if (hasDot && hasComma) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')   // 1.234,56 → 1234.56
      : s.replace(/,/g, '');                        // 1,234.56 → 1234.56
  } else if (hasComma) {
    s = s.replace(',', '.');                        // 89,90 → 89.90
  }
  const n = parseFloat(s);
  return isNaN(n) || n < 0 ? null : n;
}

// Paste a copied column of values straight down from the focused cell. Only
// kicks in for multi-value pastes; a single value uses the browser default.
function bulkPasteColumn(e, input, tbody) {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  const cells = text.split(/[\r\n\t]+/).map(s => s.trim()).filter(s => s !== '');
  if (cells.length <= 1) return; // single value → normal paste
  e.preventDefault();
  const field = input.dataset.field;
  const col = [...tbody.querySelectorAll(`.entry-input[data-field="${field}"]`)];
  const start = col.indexOf(input);
  let n = 0;
  cells.forEach((cell, i) => {
    const target = col[start + i];
    if (!target) return;
    const val = parseEntryNumber(cell);
    if (val == null) return;
    const name = target.dataset.product;
    (state.entryData[name] || (state.entryData[name] = {}))[field] = val;
    n++;
  });
  renderEntryTable();
  setStatus('analysis-status', `Pasted ${n} value(s) into the ${field === 'price' ? 'New Price' : 'New Set Value'} column`, false);
}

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

// ── Export .xlsx ─────────────────────────────────────────────
// Data Entry quick-tools (static markup, wired once).
document.getElementById('entry-prefill-btn').addEventListener('click', prefillFromLast);
document.getElementById('entry-next-empty-btn').addEventListener('click', focusNextEmpty);

// A last "did I fill everything?" gate before a write action. Returns false to
// abort when the user backs out of an incomplete export/save.
function confirmIfIncomplete(action) {
  const missing = entryMissingCount();
  if (missing === 0) return true;
  return confirm(`${missing} product(s) still have no New Price / New Set Value this month.\n\n${action} anyway?`);
}

document.getElementById('export-xlsx-btn').addEventListener('click', () => {
  if (confirmSuspiciousEntries('Export') && confirmIfIncomplete('Export')) exportXlsx();
});

function exportXlsx() {
  const snapLabel = document.getElementById('snapshot-label').value.trim() || todayLabel();

  // ── Build Summary sheet rows ──
  // Existing products + newly added pending ones
  const allExistingProducts = [...state.products];
  const newOnes = state.pendingProducts.filter(p => !allExistingProducts.find(ep => ep.name === p.name));

  // Packs (per-product booster-count override; blank = use the type default).
  // Prefer the edited Data Entry buffer, else the product's own value.
  const packOf = p => state.productPacks[p.name] != null ? state.productPacks[p.name]
                    : (p.packs != null ? p.packs : '');
  const summaryRows = [
    ['Product', 'Type', 'Release Date', 'Packs'],
    ...allExistingProducts.map(p => [p.name, p.type, p.release, packOf(p)]),
    ...newOnes.map(p => [p.name, p.type, p.release, packOf(p)]),
  ];

  // ── Build Historical Data sheet rows ──
  // Promo Value (€) is a per-snapshot column now (the promo card's own moving
  // value, fetched daily); export whatever the loaded history carries.
  const histRows = [['Product', 'Snapshot Date', 'Price (€)', 'Set Value (€)', 'Promo Value (€)']];

  // Collect all products in order
  const allProductNames = [
    ...allExistingProducts.map(p => p.name),
    ...newOnes.map(p => p.name)
  ];

  allProductNames.forEach(name => {
    const h = state.historicalData[name];
    if (h) {
      // Write existing snapshots
      state.histDates.forEach((date, i) => {
        const price = h.price[i];
        const sv    = h.setVal[i];
        const promo = h.promo ? h.promo[i] : null;
        if (price != null || sv != null || promo != null) {
          histRows.push([name, date, price ?? '', sv ?? '', promo ?? '']);
        }
      });
    }
    // Append this month's new entry if filled (promo is fetched, not entered).
    const entry = state.entryData[name];
    if (entry && (entry.price != null || entry.setVal != null)) {
      histRows.push([name, snapLabel, entry.price ?? '', entry.setVal ?? '', '']);
    }
  });

  // ── Write to XLSX using SheetJS ──
  const wb = XLSX.utils.book_new();

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{wch:36},{wch:10},{wch:14},{wch:7}];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  const wsHist = XLSX.utils.aoa_to_sheet(histRows);
  wsHist['!cols'] = [{wch:36},{wch:14},{wch:12},{wch:14},{wch:14}];
  XLSX.utils.book_append_sheet(wb, wsHist, 'Historical Data');

  // ── Build Links sheet ──
  const linkRows = [['Product', 'URL']];
  Object.entries(state.productUrls).forEach(([name, url]) => {
    if (url) linkRows.push([name, url]);
  });
  if (linkRows.length > 1) {
    const wsLinks = XLSX.utils.aoa_to_sheet(linkRows);
    wsLinks['!cols'] = [{wch:36},{wch:60}];
    XLSX.utils.book_append_sheet(wb, wsLinks, 'Links');
  }

  // Download
  const date = new Date().toISOString().slice(0,10);
  XLSX.writeFile(wb, `pokemon_analytics_${date}.xlsx`);
}

// ============================================================
// RELATIVE VALUE (actual SV/Booster vs the age-fit expectation)
// ============================================================
// linearFit() now lives in metrics.js (imported above) and additionally
// returns R² — the fit-confidence signal used by the fair price. The age-fit
// line and each product's fair price are computed once per data load in
// recomputeFit() and read by the board, scatter and relative-value views.
function renderRelativeValue() {
  const tbody = document.getElementById('relval-tbody');
  if (!tbody) return;
  const fit = state.ageFit;
  // The fit quality (age trend / R²) that used to live in this section's own
  // badge now rides the shared board badge; the lens hint says what the view is.
  const badge = document.getElementById('board-badge');
  if (badge) badge.textContent = fit
    ? `age trend ${fit.b >= 0 ? '+' : ''}${fit.b.toFixed(1)}/yr · R² ${fit.r2.toFixed(2)}`
    : 'flat';
  setBoardHint('SV/Booster vs the expected-value-for-age line — top of the list is the best value for its age (Δ vs peers).');

  // Search scopes this lens too (like the Value board); a live search
  // force-expands every group so matches are visible.
  const q = state.searchTerm.trim().toLowerCase();
  const searching = q !== '';
  const pool = visibleProducts().filter(p => !q || p.name.toLowerCase().includes(q));
  const rows = peerResiduals(pool, fit);   // sorted by residual desc

  tbody.innerHTML = '';
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="6"><div class="portfolio-empty">No products to compare — clear the search or type filter.</div></td></tr>`;
    return;
  }
  // Nest the residual ranking under the same Era → Set → Product tree as the
  // board. peerResiduals() returns bare {name,…} objects (no release), so map
  // each back to its product for grouping and keep a name→residual lookup for
  // the leaf; products stay in residual order within a set.
  const byName = new Map(pool.map(p => [p.name, p]));
  const resByName = new Map(rows.map(r => [r.name, r]));
  const ordered = rows.map(r => byName.get(r.name)).filter(Boolean);
  renderBoardList(tbody, ordered, {
    colspan: 6,
    expandedEras: state.relvalExpandedEras,
    expandedSets: state.relvalExpandedSets,
    rerender: renderRelativeValue,
    searching,
    leaf: p => relvalRowTr(resByName.get(p.name)),
  });
}

// One Relative Value leaf row (the six-column residual line). Same open-drill
// affordance as the board: whole row for the mouse, the named button as the
// keyboard/screen-reader target (stopPropagation avoids a double-open).
function relvalRowTr(r) {
  const good = r.residual >= 0;
  const color = good ? 'var(--accent4)' : 'var(--accent2)';
  const tr = document.createElement('tr');
  tr.className = 'grp-product';
  tr.innerHTML = `
    <td class="product-name" title="${r.name}"><span class="pn-head">${selCheckbox(r.name)}<button type="button" class="row-open" aria-haspopup="dialog">${r.name}</button></span></td>
    <td class="col-detail">${typeBadge(r.type)}</td>
    <td class="num col-detail">${fmt(r.age, 1)}</td>
    <td class="num col-detail">${fmt(r.svb, 1)}×</td>
    <td class="num col-detail" style="color:var(--muted)">${fmt(r.expected, 1)}×</td>
    <td class="num" style="color:${color}">${good ? '▲ +' : '▼ '}${fmt(r.residual, 1)}×</td>
  `;
  tr.addEventListener('click', e => { if (e.target.closest('.sel-check')) return; openDrill(r.name); });
  tr.querySelector('.row-open').addEventListener('click', e => { e.stopPropagation(); openDrill(r.name); });
  return tr;
}

// ============================================================
// MOMENTUM & DRAWDOWN (from the tracked price / set-value history)
// ============================================================
// The math lives in metrics.js (momentum()); this wrapper just resolves the
// product's history from the app state.
function computeMomentum(name) {
  return momentum(state.historicalData[name], state.histDates);
}
function renderMomentum() {
  const tbody = document.getElementById('momentum-tbody');
  if (!tbody) return;
  const badge = document.getElementById('board-badge');
  if (badge) badge.textContent = 'By deepest dip';
  setBoardHint('Recent price action — 7d / 30d change and drawdown from peak, sorted by the deepest dip (a possible buying window).');

  // Search scopes this lens too; a live search force-expands every group.
  const q = state.searchTerm.trim().toLowerCase();
  const searching = q !== '';
  const rows = visibleProducts().filter(p => !q || p.name.toLowerCase().includes(q))
    .map(p => ({ p, m: computeMomentum(p.name) }))
    .filter(r => r.m)
    .sort((a, b) => (a.m.drawdown ?? 0) - (b.m.drawdown ?? 0)); // deepest dip first

  tbody.innerHTML = '';
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="7"><div class="portfolio-empty">No products with price history — clear the search or type filter.</div></td></tr>`;
    return;
  }
  // Same Era → Set → Product tree as the board; products stay in deepest-dip
  // order within a set, keyed back to their computed momentum for the leaf.
  const mByName = new Map(rows.map(r => [r.p.name, r.m]));
  const ordered = rows.map(r => r.p);
  renderBoardList(tbody, ordered, {
    colspan: 7,
    expandedEras: state.momentumExpandedEras,
    expandedSets: state.momentumExpandedSets,
    rerender: renderMomentum,
    searching,
    leaf: p => momentumRowTr(p, mByName.get(p.name)),
  });
}

// One Momentum leaf row (the seven-column change/drawdown line).
function momentumRowTr(p, m) {
  const pctCell = (v, cls = '') => {
    if (v == null) return `<td class="num ${cls}" style="color:var(--muted)">—</td>`;
    const c = v > 0.05 ? 'var(--accent4)' : v < -0.05 ? 'var(--accent2)' : 'var(--muted)';
    const arrow = v > 0.05 ? '▲ +' : v < -0.05 ? '▼ ' : '';
    return `<td class="num ${cls}" style="color:${c}">${arrow}${fmt(v, 1)}%</td>`;
  };
  const ddCell = v => {
    if (v == null) return `<td class="num" style="color:var(--muted)">—</td>`;
    const c = v < -0.05 ? 'var(--accent2)' : 'var(--muted)';
    return `<td class="num" style="color:${c}">${fmt(v, 1)}%</td>`;
  };
  const tr = document.createElement('tr');
  tr.className = 'grp-product';
  // Phone column priority (like the board): keep Product · 30d · vs Peak; the
  // rest are .col-detail (dropped < 680px) and remain in the drill-down.
  tr.innerHTML = `
    <td class="product-name" title="${p.name}"><span class="pn-head">${selCheckbox(p.name)}<button type="button" class="row-open" aria-haspopup="dialog">${p.name}</button></span></td>
    <td class="col-detail">${typeBadge(p.type)}</td>
    <td class="num col-detail">${money(m.price)}</td>
    ${pctCell(m.change7d, 'col-detail')}
    ${pctCell(m.change30d)}
    ${pctCell(m.svSinceFirst, 'col-detail')}
    ${ddCell(m.drawdown)}
  `;
  // Whole row opens the drill for the mouse; the named button is the a11y target.
  tr.addEventListener('click', e => { if (e.target.closest('.sel-check')) return; openDrill(p.name); });
  tr.querySelector('.row-open').addEventListener('click', e => { e.stopPropagation(); openDrill(p.name); });
  return tr;
}

// ============================================================
// PRODUCT DRILL-DOWN — one product, one screen
// ============================================================
let drillPriceChart = null;
let drillSvbChart   = null;

function openDrill(name) {
  const p = state.products.find(pp => pp.name === name);
  if (!p) return;
  state.drillProduct = name;
  // Set the accessible name first (focus moves in on open), then SHOW the modal,
  // then build the body. The charts must be created against a *visible*
  // container: a responsive Chart.js canvas built while the dialog is still
  // display:none measures 0×0, and depending on the entry point (opening from
  // the scatter's canvas click) never gets a resize callback — so it stays blank.
  // Rendering after the overlay is visible sizes every chart correctly.
  document.getElementById('drill-title').textContent = p.name;
  openOverlay('drill-modal');  // show first…
  renderDrill();               // …then fill it, with the charts sized to a visible box
}
function closeDrill() {
  closeOverlay('drill-modal');
  if (drillPriceChart) { drillPriceChart.destroy(); drillPriceChart = null; }
  if (drillSvbChart)   { drillSvbChart.destroy();   drillSvbChart = null; }
  state.drillProduct = null;
}

// ── Set logos (TCGdex) ──
// A name→logo-base-URL map, fetched once (lazily, on the first drill-down) from
// the free TCGdex API and cached for the session. Best-effort: any failure —
// offline, blocked egress, CORS, an unmatched set — falls back silently to the
// text title (never a broken image). Logos are shown for identification /
// informational purposes only; attribution + the non-affiliation notice live in
// the page footer.
const TCGDEX_SETS_URL = 'https://api.tcgdex.net/v2/en/sets';
const normSetName = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
let setLogoMap = null;      // normalised set name → logo base URL (append .png)
let setLogoPromise = null;
function ensureSetLogos() {
  if (setLogoMap) return Promise.resolve(setLogoMap);
  if (setLogoPromise) return setLogoPromise;
  setLogoPromise = (async () => {
    const map = {};
    try {
      const res = await fetch(TCGDEX_SETS_URL, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        for (const s of await res.json()) {
          if (s && s.name && s.logo) map[normSetName(s.name)] = s.logo;
        }
      }
    } catch (_) { /* offline / blocked / CORS — text title is the fallback */ }
    setLogoMap = map;
    return map;
  })();
  return setLogoPromise;
}

// Resolve the product's set to a TCGdex logo and show it in the drill header.
// Async and guarded on drillProduct, so a slow fetch that resolves after the
// user has moved to another product (or closed the dialog) is ignored.
//
// The set name is derived from the product's *own* name (SKU suffix stripped),
// not from a release-date grouping: twin sets that share a release date (Black
// Bolt / White Flare) would otherwise be merged into one mislabelled group and
// match no logo. Any set whose name differs from TCGdex's — or that TCGdex
// hasn't added yet — is pinned in SET_LOGO_ALIASES (normalised app set name →
// normalised TCGdex set name), the one place to fix a future mismatch.
// Strips a trailing *sequence* of SKU tokens, not just one: a "Booster Bundle
// Display" SKU is two tokens (Booster Bundle + Display), so a single-token strip
// left "… Booster Bundle" and matched no set logo (and split the Display product
// into its own board set-group). The (?:…)+ repetition peels every trailing
// token — longer variants first so "Booster Bundle" wins over "Bundle".
const SET_LOGO_SKU_RE = /(?:\s+(?:Elite Trainer Box|Booster Box|Booster Bundle|Booster Pack|Booster Display|ETB|Bundle|Display|Box|Pack))+\s*$/i;
const SET_LOGO_ALIASES = {
  // 'appnormalisedsetname': 'tcgdexnormalisedsetname',
};
function setLogoKey(productName) {
  const key = normSetName(productName.replace(SET_LOGO_SKU_RE, '').trim());
  return SET_LOGO_ALIASES[key] || key;
}
// The drill-down's set-identity header. Always renders — a category-tinted
// accent (categoryColor), the set name as a mono label, and the type badge — so
// a product is never a blank title, and carries zero third-party-image rights.
// The TCGdex set logo is a best-effort *upgrade*: it swaps in over the set-name
// text on load, guarded on drillProduct so a late fetch can't paint onto another
// product; any miss (offline/blocked/unmatched/404) leaves the text identity.
function renderDrillIdentity(p) {
  const img    = document.getElementById('drill-logo');
  const nameEl = document.getElementById('drill-set-name');
  const setName = p.name.replace(SET_LOGO_SKU_RE, '').trim();

  document.getElementById('drill-identity').style.borderLeftColor = categoryColor(p.type);
  nameEl.textContent = setName;
  nameEl.hidden = false;
  document.getElementById('drill-type-badge').innerHTML = typeBadge(p.type);

  img.hidden = true;
  img.removeAttribute('src');
  ensureSetLogos().then(map => {
    if (state.drillProduct !== p.name) return;
    const base = map[setLogoKey(p.name)];
    if (!base) return;                                   // unmatched → set-name text stays
    img.onload  = () => { if (state.drillProduct === p.name) { img.hidden = false; nameEl.hidden = true; } };
    img.onerror = () => { img.hidden = true; nameEl.hidden = false; };
    img.alt = setName + ' set logo';
    img.src = base + '.png';
  });
}

function renderDrill() {
  const p = state.products.find(pp => pp.name === state.drillProduct);
  if (!p) return;
  const m = computeMomentum(p.name);
  const v = p.verdict;

  document.getElementById('drill-title').textContent = p.name;
  renderDrillIdentity(p);

  // Verdict banner
  const vb = document.getElementById('drill-verdict');
  const vcol = toneColor(v?.tone);
  vb.style.color = vcol;
  vb.style.borderLeftColor = vcol;
  vb.textContent = v ? `${v.tone === 'good' ? '▲' : v.tone === 'bad' ? '▼' : '•'} ${v.label}` : '—';

  // Stat tiles
  const trusted = fairPriceTrusted();
  // Old sets past the fit's moving age limit get no fair price (vintage sealed is
  // collector-priced, off the value-density line — inverting the decayed fit would
  // invent a number). Explain that rather than a bare "—". The limit is derived
  // from the current fit, so it moves as the model refits (fairPriceMaxAge()).
  const maxAge = fairPriceMaxAge(state.ageFit);
  const beyondModel = p.fairPrice == null && maxAge != null && p.age != null && p.age > maxAge;
  const gapTxt = beyondModel ? `beyond age model (~${fmt(maxAge, 0)} yr)`
    : p.fairGap == null ? '—'
    : p.fairGap === 0 ? 'at fair'
    : `${Math.abs(p.fairGap)}% ${p.fairGap < 0 ? 'under' : 'over'}`;
  const gapCol = p.fairGap == null || !trusted ? 'var(--muted)' : p.fairGap < 0 ? 'var(--accent4)' : 'var(--accent2)';
  const pct = (val, dp = 1) => val == null ? '—' : `${val > 0 ? '+' : ''}${fmt(val, dp)}%`;
  const chCol = val => val == null ? 'var(--muted)' : val > 0.05 ? 'var(--accent4)' : val < -0.05 ? 'var(--accent2)' : 'var(--muted)';
  const relTxt = p.release ? new Date(p.release).toLocaleDateString('en-SE', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
  const ageTxt = p.age == null ? '' : p.age < 0 ? 'upcoming' : `${fmt(p.age, 1)} yr old`;
  const stat = (k, v, s = '', vcol = 'var(--text)') =>
    `<div class="drill-stat"><div class="k">${k}</div><div class="v" style="color:${vcol}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  // A bundled promo card (e.g. an ETB's stamped promo) isn't part of the set's
  // singles. The Live Price is the TRUE full price the buyer pays — we never reduce
  // it, or we'd show a false price; the promo is only netted out of the per-booster
  // value KPIs (SV/Booster). The note here just states the promo card's own value,
  // for reference — it makes no claim about the price.
  const promoNote = p.promoValue > 0 ? `${money(p.promoValue)} promo card` : '';
  const tiles = [
    stat('Live Price', p.price != null ? money(p.price) : '—', promoNote),
    stat('Fair Price', p.fairPrice != null ? money(p.fairPrice) : '—', gapTxt + (trusted ? '' : ' · low fit'), gapCol),
    stat('SV / Booster', `${fmt(p.svPerBooster, 1)}×`, `set value ${pct(m?.svSinceFirst)}`),
    stat('Set Value', p.setVal != null ? money(p.setVal) : '—', 'value of the set’s singles'),
    stat('Drawdown', m ? pct(m.drawdown) : '—', 'vs tracked peak', m && m.drawdown < -0.05 ? 'var(--accent2)' : 'var(--muted)'),
    stat('30d change', m ? pct(m.change30d) : '—', `7d ${m && m.change7d != null ? pct(m.change7d) : '—'}`, chCol(m?.change30d)),
    stat('Wtd. Score', fmt(p.score, 1), `age weight ${fmt(p.ageWeight, 2)}`),
    stat('Released', relTxt, ageTxt),
  ];
  // Loose pack price: reference only. Show the market price of a single booster
  // bought loose, and the premium a buyer pays per booster to buy sealed instead
  // (positive = sealed dearer per pack; negative = sealed cheaper in bulk). It is
  // never a ranked purchase — a loose pack has no sealed-box premium and would
  // otherwise top every list.
  const loose = loosePackFor(p);
  if (loose) {
    const boosters = p.boosters || boostersFromType(p.type);
    const prem = (loose.price > 0 && p.pricePerBooster != null)
      ? ((p.pricePerBooster - loose.price) / loose.price) * 100 : null;
    const premTxt = prem == null ? 'per single booster'
      : `sealed ${prem >= 0 ? '+' : '−'}${fmt(Math.abs(prem), 0)}% / booster`;
    tiles.push(stat('Loose pack price', money(loose.price), premTxt, 'var(--muted)'));
    // Sealed premium: the € you pay to buy sealed vs the same booster count bought
    // loose (price − loose × boosters). Positive = the premium for a sealed box;
    // negative = sealed is cheaper than the loose equivalent (a bulk discount,
    // highlighted green as the notable case).
    if (p.price != null && boosters) {
      const premEur = p.price - loose.price * boosters;
      const premEurTxt = `${premEur >= 0 ? '+' : '−'}${money(Math.abs(premEur))}`;
      tiles.push(stat('Sealed premium', premEurTxt, `vs ${boosters} loose packs`,
        premEur < 0 ? 'var(--accent4)' : 'var(--text)'));
    }
  }
  document.getElementById('drill-stats').innerHTML = tiles.join('');

  renderDrillLinks(p);
  renderDrillPriceChart(p);
  renderDrillSvbChart(p);
  renderDrillIngredients(p, m);
  renderDrillMaturity(p);
  renderDrillHolding(p);

  // The what-if sandbox is scoped to the product on screen: point it at this
  // product and seed the sliders from its current values.
  state.scenarioProduct = p.name;
  initScenario();
}

// Direct links to the source marketplaces so the user can go check listings /
// buy. Cardmarket uses the tracked product URL when we have one (the Links
// sheet / cloud), else a name search; eBay is always a name search. Built via
// DOM APIs so a stored URL can't break out of the attribute.
function renderDrillLinks(p) {
  const wrap = document.getElementById('drill-links');
  wrap.innerHTML = '';
  const cmUrl = state.productUrls[p.name]
    || `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(p.name)}`;
  const ebayUrl = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent('Pokemon ' + p.name)}`;
  const label = document.createElement('span');
  label.className = 'k';
  label.textContent = 'Buy / view';
  wrap.appendChild(label);
  for (const [text, url] of [['Cardmarket', cmUrl], ['eBay', ebayUrl]]) {
    const a = document.createElement('a');
    a.className = 'text-link';
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', `View ${p.name} on ${text} (opens in a new tab)`);
    a.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-link"/></svg>';
    a.appendChild(document.createTextNode(text));
    wrap.appendChild(a);
  }
}

function renderDrillPriceChart(p) {
  const h = state.historicalData[p.name] || { price: [], setVal: [] };
  const labels = state.histDates;
  // Convert to the active display currency for plotting; the axis/tooltip below
  // then label the already-converted values with symFmt (no second conversion).
  const rate = fxRate();
  const priceData = timePoints(labels.map((_, i) => h.price[i] != null ? h.price[i] * rate : null));
  const fair = p.fairPrice != null ? p.fairPrice * rate : null;
  const band = VERDICT.OVER_SOFT / 100; // the "fair — no edge" zone, ±this
  const flat = val => timePoints(labels.map(() => val));

  const datasets = [{
    label: 'Price', data: priceData, spanGaps: true,
    borderColor: COLOR.gold, backgroundColor: alpha(COLOR.gold, 0.06),
    tension: 0.35, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.gold, fill: false, order: 0,
  }];
  if (fair != null) {
    datasets.push(
      { label: '__bandTop', data: flat(fair * (1 + band)), borderWidth: 0, pointRadius: 0, fill: false, order: 3 },
      { label: '__bandBot', data: flat(fair * (1 - band)), borderWidth: 0, pointRadius: 0,
        backgroundColor: 'rgba(127,212,147,0.08)', fill: '-1', order: 3 },
      { label: 'Fair price', data: flat(fair), borderColor: 'rgba(255,255,255,0.45)',
        borderDash: [6, 5], borderWidth: 1.5, pointRadius: 0, fill: false, order: 2 },
    );
  }
  // 30-day moving average of the tracked price — a slow reference line that says
  // whether today sits rich or cheap vs its own trailing month, on the very series
  // the board ranks. Only appears where a real ~month of daily snapshots exists
  // behind a point (movingAverageSeries suppresses the sparse monthly region), so
  // it fills in as the daily history deepens. It smooths our already-blended daily
  // price, so it is a reference, not an independent market read — see the helper.
  const maPts = movingAverageSeries((h.price || []).map(v => v != null ? v * rate : null), labels);
  if (maPts.length) {
    datasets.push({
      label: '30-day avg', data: maPts, spanGaps: true,
      borderColor: alpha(COLOR.gold, 0.55), backgroundColor: 'transparent',
      borderDash: [3, 4], borderWidth: 1.5, tension: 0.35,
      pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.gold, fill: false, order: 1,
    });
  }
  // Loose-equivalent line: what this product's boosters would cost bought as
  // single loose packs (loose pack price × boosters), on the same € axis as the
  // sealed Price — the gap between the two lines is the sealed premium over time.
  // The loose pack accrues its own daily snapshots, so this fills in as the
  // tracked history grows. Only added when the set has a PACK with price history.
  const loose = loosePackFor(p);
  if (loose) {
    const lp = state.historicalData[loose.name];
    const lb = p.boosters || boostersFromType(p.type);
    if (lp && lp.price && lb) {
      const looseData = labels.map((_, i) => lp.price[i] != null ? lp.price[i] * lb * rate : null);
      if (looseData.some(v => v != null)) {
        datasets.push({
          label: `Loose equivalent (${lb}×)`, data: timePoints(looseData), spanGaps: true,
          borderColor: COLOR.blue, backgroundColor: alpha(COLOR.blue, 0.06),
          borderDash: [4, 4], tension: 0.35, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.blue,
          fill: false, order: 1,
        });
      }
    }
  }
  if (drillPriceChart) drillPriceChart.destroy();
  drillPriceChart = new Chart(document.getElementById('drill-price-chart'), {
    type: 'line',
    data: { datasets },   // {x,y} time points — no category labels
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, boxWidth: 12,
          filter: item => !item.text.startsWith('__') } },
        tooltip: { callbacks: {
          title: timeTooltipTitle,
          label: ctx => ctx.dataset.label.startsWith('__') ? null : ` ${ctx.dataset.label}: ${symFmt(ctx.parsed.y)}`,
        } },
      },
      // Axes stay at every width: the drill-down is analytical (read a price on a
      // date) and there's no hover on touch, so a phone user needs the y-axis to
      // read values. (Only the Portfolio hero chart goes axeless on mobile — its
      // current-value tiles sit right above it.)
      scales: {
        x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, 'drill'),
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 }, callback: v => symFmt(v) } },
      },
    },
  });
}

function renderDrillSvbChart(p) {
  const h = state.historicalData[p.name] || { price: [], setVal: [] };
  const boosters = p.boosters || boostersFromType(p.type) || 1;
  // SV/Booster at each snapshot where both price and set value are present.
  const data = timePoints(state.histDates.map((_, i) => {
    const pr = h.price[i], sv = h.setVal[i];
    return (pr != null && pr > 0 && sv != null) ? (sv * boosters) / pr : null;
  }));
  if (drillSvbChart) drillSvbChart.destroy();
  drillSvbChart = new Chart(document.getElementById('drill-svb-chart'), {
    type: 'line',
    data: { datasets: [{
      label: 'SV / Booster', data, spanGaps: true,
      borderColor: COLOR.blue, backgroundColor: alpha(COLOR.blue, 0.06),
      tension: 0.35, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.blue, fill: true,
    }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        title: timeTooltipTitle,
        label: ctx => ` ${ctx.parsed.y.toFixed(1)}× booster cost`,
      } } },
      scales: {
        x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, 'drill'),
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 }, callback: v => v + '×' } },
      },
    },
  });
}

function renderDrillIngredients(p, m) {
  const row = (lbl, val, col = 'var(--text)') =>
    `<div class="drill-ingredient"><span class="lbl">${lbl}</span><span style="color:${col}">${val}</span></div>`;
  const trusted = fairPriceTrusted();
  const gap = p.fairGap == null ? 'no fair-price read'
    : `${p.fairGap === 0 ? 'at fair' : Math.abs(p.fairGap) + '% ' + (p.fairGap < 0 ? 'under' : 'over')} fair`;
  const fitTxt = state.ageFit ? `R² ${state.ageFit.r2.toFixed(2)} ${trusted ? '(trusted)' : '(weak — verdict ignores fair price)'}` : '—';
  // Momentum signal line, shown only when the buy flag or the sell caution fires
  // (the last-snapshot price move vs the set value) — the same signals the board
  // flags. Omitted when neither is active, to keep the readout to what matters.
  const signalRow = isSellSignal(p.name)
    ? row('Momentum signal', 'un-backed run-up — price rose, value didn’t follow', 'var(--accent2)')
    : isBuySignal(p.name)
    ? row('Momentum signal', 'buy opportunity — price dropped, value held', 'var(--accent4)')
    : '';
  document.getElementById('drill-ingredients').innerHTML = [
    row('Gap to fair price', gap, p.fairGap == null || !trusted ? 'var(--muted)' : p.fairGap < 0 ? 'var(--accent4)' : 'var(--accent2)'),
    row('Drawdown vs peak', m ? `${fmt(m.drawdown, 1)}%` : '—', m && m.drawdown <= VERDICT.NEAR_LOW ? 'var(--accent4)' : 'var(--muted)'),
    row('Set-value trend', m && m.svSinceFirst != null ? `${m.svSinceFirst > 0 ? '+' : ''}${fmt(m.svSinceFirst, 1)}% since first snapshot` : '—',
        m && m.svSinceFirst != null ? (m.svSinceFirst >= VERDICT.SV_MOVE ? 'var(--accent4)' : m.svSinceFirst <= -VERDICT.SV_MOVE ? 'var(--accent2)' : 'var(--muted)') : 'var(--muted)'),
    signalRow,
    row('Age-fit confidence', fitTxt, 'var(--muted)'),
  ].join('');
}

// The "how settled is this data?" readout: raw stability facts (age, how much
// history we have, and how much price/set value have swung) so a buyer can judge
// a young product's risk for themselves. Deliberately does NOT feed the verdict or
// the fair price — it only reports. Hidden entirely when there's no history to
// characterise. Swings are %, so no currency conversion; counts/days are units.
function renderDrillMaturity(p) {
  const sec = document.getElementById('drill-maturity-sec');
  const dm = dataMaturity(state.historicalData[p.name], state.histDates);
  if (!dm) { sec.style.display = 'none'; return; }
  sec.style.display = '';
  const row = (lbl, val, col = 'var(--text)') =>
    `<div class="drill-ingredient"><span class="lbl">${lbl}</span><span style="color:${col}">${val}</span></div>`;
  const span = dm.spanDays == null ? ''
    : dm.spanDays >= 60 ? ` over ${Math.round(dm.spanDays / 30)} mo`
    : ` over ${dm.spanDays} d`;
  const ageTxt = p.age == null ? '—' : p.age < 0 ? 'upcoming' : `${fmt(p.age, 1)} yr since release`;
  const swingTxt = v => v == null ? '—' : `${fmt(v, 0)}% peak-to-trough`;
  // A young product (below the age-weight threshold) is the risky case the note
  // is about — surface the age in the accent used elsewhere for "watch", not as a
  // verdict, just to draw the eye to what makes it unsettled.
  const young = p.age != null && p.age >= 0 && p.age < state.ageThreshold;
  document.getElementById('drill-maturity').innerHTML = [
    row('Age', ageTxt, young ? 'var(--accent)' : 'var(--muted)'),
    row('Tracked history', `${dm.snapshots} snapshot${dm.snapshots === 1 ? '' : 's'}${span}`,
        dm.snapshots < 3 ? 'var(--accent)' : 'var(--muted)'),
    row('Set-value swing', swingTxt(dm.svSwingPct), 'var(--muted)'),
    row('Price swing', swingTxt(dm.priceSwingPct), 'var(--muted)'),
  ].join('');
}

function renderDrillHolding(p) {
  const sec = document.getElementById('drill-holding-sec');
  const box = document.getElementById('drill-holding');
  if (!state.sbUser) { sec.style.display = 'none'; return; }
  sec.style.display = '';
  const h = state.holdings[p.name];
  const parts = [];
  if (h) {
    const r = portfolioRows().find(x => x.name === p.name);
    const pnlCol = r && r.pnl != null ? (r.pnl >= 0 ? 'var(--accent4)' : 'var(--accent2)') : 'var(--muted)';
    parts.push(`<div class="drill-ingredient"><span class="lbl">Holding</span><span>${fmt(r.qty)} × cost ${money(r.cost)}</span></div>`);
    parts.push(`<div class="drill-ingredient"><span class="lbl">Unrealised Profit & Loss</span><span style="color:${pnlCol}">${r.pnl != null ? (r.pnl >= 0 ? '+' : '') + money(r.pnl) + ` (${r.pnlPct != null ? (r.pnlPct * 100).toFixed(1) + '%' : '—'})` : '—'}</span></div>`);
  }
  const a = alertEntry(p.name);
  if (a) {
    const s = alertState(p.name);
    const hit = s && s.triggered;
    const lbl = a.type === 'fair'
      ? `≥${a.pct}% below fair${s && s.target != null ? ` (${money(s.target)})` : ''}`
      : `below ${money(a.target)}`;
    parts.push(`<div class="drill-ingredient"><span class="lbl">Price alert</span><span style="color:${hit ? 'var(--accent)' : 'var(--muted)'}">${hit ? '<svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg> ' : ''}buy ${lbl}${hit ? ' · hit' : ''}</span></div>`);
  }
  box.innerHTML = parts.length ? parts.join('') : `<div class="portfolio-empty" style="padding:14px;">No holding or alert set for this product — add one in the Portfolio tab.</div>`;
}

// ============================================================
// COLLAPSIBLE SECTION EXPLAINERS
// ============================================================
// Every analysis section carries a .section-desc explaining what it shows —
// invaluable on first read, pure scroll cost forever after. Measured on a
// phone: 1,478px, 17.7% of the page, ~1.9 screenfuls before the board.
//
// The text is only ever *hidden*, never removed, so a first-time visitor and a
// screen reader can still get to it; each block gains a toggle, and one control
// in the header does all of them at once. The choice persists in localStorage.
// They start collapsed at every width: the explainers are reference material,
// read once, and the page is what someone came for.
//
// Toggles are built here rather than written into the markup: there are 14
// blocks and the button is pure chrome, so generating it keeps the HTML about
// the content. The class names are written as literals below, so the dead-code
// checker still sees them — no CONSTRUCTED allowlist entry needed.
// Declared above INIT on purpose: INIT runs inline at module evaluation and
// calls initSectionDescriptions(), so these module-level consts must already
// be initialised — below INIT they are in the temporal dead zone and the call
// throws, taking the rest of INIT's wiring with it.
const DESC_KEY = 'sta-desc-collapsed';
const DESC_SEL = '#tab-analysis .section-desc, #tab-analysis .kpi-intro, #tab-portfolio .section-desc';

// Section ids are positional (desc-0, desc-1, …). The blocks are static markup,
// so the order is stable between loads; inserting a new section mid-page shifts
// the ids after it, which at worst means a remembered choice lands on the
// neighbouring section once.
const descId = i => 'desc-' + i;

function readCollapsedDescs() {
  try {
    const raw = JSON.parse(localStorage.getItem(DESC_KEY) || 'null');
    return Array.isArray(raw) ? new Set(raw) : null;   // null = nothing stored yet
  } catch {
    return null;   // private mode / corrupt value — fall back to the default
  }
}

function saveCollapsedDescs(set) {
  try { localStorage.setItem(DESC_KEY, JSON.stringify([...set])); } catch { /* non-fatal */ }
}

// The section this block explains, for the toggle's accessible name — the
// eyebrow immediately above it, if there is one.
function descSectionName(desc) {
  let prev = desc.previousElementSibling;
  for (let hops = 0; prev && hops < 2; hops++, prev = prev.previousElementSibling) {
    if (prev.classList.contains('section-eyebrow')) return prev.textContent.trim();
  }
  return '';
}

function initSectionDescriptions() {
  const descs = [...document.querySelectorAll(DESC_SEL)];
  if (!descs.length) return;
  const descToggles = [];

  // Collapsed is the default at every width — the page is a decision tool, and
  // the explainers are reference material you need once. A first-time visitor
  // still sees the ⓘ standing in for each one, plus "Show explanations" in the
  // header. A stored choice always wins over the default.
  const stored = readCollapsedDescs();
  const collapsed = stored || new Set(descs.map((_, i) => descId(i)));

  const allBtn = document.getElementById('desc-toggle-all');

  function paint() {
    descs.forEach((desc, i) => {
      const id = descId(i);
      const isOpen = !collapsed.has(id);
      const btn = descToggles[i];
      // Expanded, the toggle rides at the end of the paragraph's last line, so
      // showing the text costs no extra height — a button on its own row for
      // each of 14 blocks added ~550px to the page, which is the very thing
      // this feature exists to remove. Collapsed, it moves out and becomes the
      // ⓘ affordance standing in for the text. Move before hiding: a button
      // still inside a hidden <p> would disappear with it.
      if (isOpen) desc.append(btn); else desc.after(btn);
      desc.hidden = !isOpen;
      btn.classList.toggle('inline', isOpen);
      btn.setAttribute('aria-expanded', String(isOpen));
      // Visible text is the start of the accessible name (WCAG 2.5.3), with
      // the section appended so 14 identical buttons stay tellable apart.
      const label = isOpen ? 'Hide explanation' : 'What this section shows';
      const section = descSectionName(desc);
      // The icon marks the collapsed state; expanded, the words are enough.
      const mark = isOpen ? '' : '<svg class="icon" aria-hidden="true"><use href="#i-info"/></svg>';
      btn.innerHTML = mark + label;
      btn.setAttribute('aria-label', section ? `${label} — ${section}` : label);
    });
    if (allBtn) {
      const allHidden = collapsed.size === descs.length;
      allBtn.textContent = allHidden ? 'Show explanations' : 'Hide explanations';
      allBtn.setAttribute('aria-pressed', String(allHidden));
    }
  }

  descs.forEach((desc, i) => {
    const id = descId(i);
    desc.id = id;
    desc.classList.add('has-toggle');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'desc-toggle';
    btn.setAttribute('aria-controls', id);
    descToggles.push(btn);
    btn.addEventListener('click', () => {
      if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
      saveCollapsedDescs(collapsed);
      paint();
    });
    desc.after(btn);
  });

  if (allBtn) {
    allBtn.addEventListener('click', () => {
      const allHidden = collapsed.size === descs.length;
      collapsed.clear();
      if (!allHidden) descs.forEach((_, i) => collapsed.add(descId(i)));
      saveCollapsedDescs(collapsed);
      paint();
    });
  }

  paint();
}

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
const SB_CFG     = window.SUPABASE_CONFIG || {};
const SB_ENABLED = !!(SB_CFG.url && SB_CFG.anonKey);
const SB_SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';

// ── Error monitoring, stage 2: the client_errors beacon ──
// Reports runtime errors (captured by the early handlers near the top of the
// file, plus explicit calls at swallowed-error sites) into the insert-only
// client_errors table, so a failure in a scoring or load path is visible to
// the admin instead of dying in a toast. Fire-and-forget and hard-capped:
// reporting must never throw, loop, or flood.
const ERR_REPORT_MAX = 10;   // per session
let errReportedCount = 0;
const errReportedSeen = new Set();

function reportClientError(entry) {
  try {
    if (!state.sbClient) return; // static mode or pre-init: nowhere to send
    const message = String(entry.message || 'unknown error').slice(0, 500);
    if (errReportedSeen.has(message) || errReportedCount >= ERR_REPORT_MAX) return;
    errReportedSeen.add(message);
    errReportedCount++;
    state.sbClient.from('client_errors').insert({
      user_id: state.sbUser ? state.sbUser.id : null,
      message,
      stack: entry.stack ? String(entry.stack).slice(0, 2000) : null,
      url: location.href.slice(0, 300),
      user_agent: navigator.userAgent.slice(0, 300),
      context: document.querySelector('.tab-btn.active')?.dataset.tab || null,
    }).then(() => {}, () => {});
  } catch (_) { /* reporting must never break the app */ }
}

function initErrorReporting() {
  window.__onClientError = reportClientError;
  (window.__clientErrors || []).splice(0).forEach(reportClientError);
}

// ── Privacy-friendly analytics: anonymous, aggregate view counts ──
// Records which surface (tab, or the logged-out demo) was seen, at most ONCE per
// surface per session, into the insert-only page_views table. Deliberately
// self-rolled (no third-party script, no cookie) and privacy-minimal: no user
// id, IP, referrer or user agent is stored — just an anonymous count per
// surface, so it needs no consent banner. Fire-and-forget, hard-deduped, and a
// no-op in static mode (and pre-init) exactly like the error beacon.
const viewsRecorded = new Set();
function recordView(view) {
  try {
    if (!state.sbClient) return;                 // static mode / pre-init: nowhere to send
    const v = String(view || '').slice(0, 40);
    if (!v || viewsRecorded.has(v)) return; // once per surface per session
    viewsRecorded.add(v);
    state.sbClient.from('page_views').insert({ view: v }).then(() => {}, () => {});
  } catch (_) { /* analytics must never break the app */ }
}

function loadSupabaseSdk() {
  return new Promise((resolve, reject) => {
    if (window.supabase) return resolve(window.supabase);
    const s = document.createElement('script');
    s.src = SB_SDK_URL;
    s.onload  = () => window.supabase ? resolve(window.supabase)
                                      : reject(new Error('Supabase SDK loaded but global missing'));
    s.onerror = () => reject(new Error('Failed to load the Supabase SDK from CDN'));
    document.head.appendChild(s);
  });
}

function showAuthOverlay(show) {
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
const openPasswordRecovery = () => openPasswordForm(true);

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
function setAuthedUI(user) {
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

// ── News: TCG-first headlines from the public `news` table ──
// Browsers can't fetch third-party RSS (no CORS), so a scheduled server job
// (supabase/functions/news-fetch) writes rows here; the client only reads. The
// table is public-read, so this runs for both signed-in and logged-out (demo)
// visitors. Fire-and-forget — a news failure never blocks the app or the demo.
// Only headline + source + link is shown; never article bodies.
const NEWS_CATS = [
  { key: 'tcg',       label: 'Pokémon TCG' },   // priority — always first
  { key: 'investing', label: 'Investing' },
  { key: 'business',  label: 'Business' },
];

async function loadNews() {
  if (!state.sbClient) return;
  try {
    const { data, error } = await state.sbClient.from('news')
      .select('source,category,title,url,published_at')
      .order('published_at', { ascending: false, nullsFirst: false })
      .limit(120);
    if (error) throw error;
    state.newsItems = data || [];
  } catch { state.newsItems = []; }   // stay silent; the panel simply won't show
  renderNews();
}

function newsAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (isNaN(s) || s < 0) return '';
  if (s < 3600)  return `${Math.max(1, Math.round(s / 60))}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
const newsCatLabel = k => (NEWS_CATS.find(c => c.key === k) || {}).label || k;

function newsRowHtml(n) {
  const ago = n.published_at ? ` · ${newsAgo(n.published_at)}` : '';
  return `<li><a class="news-link" href="${escHtml(safeUrl(n.url))}" target="_blank" rel="noopener noreferrer">
    <div class="news-title">${escHtml(n.title)}</div>
    <div class="news-meta"><span class="news-cat">${escHtml(newsCatLabel(n.category))}</span> · ${escHtml(n.source)}${ago}</div>
  </a></li>`;
}

function renderNews() {
  const has = state.newsItems.length > 0;
  // The grouped full list, by category (TCG first, newest within), rendered into
  // the News tab pane (the only .news-full now — the demo teaser/overlay were
  // removed; the demo teases News as an account feature instead).
  const grouped = has ? NEWS_CATS.map(c => {
    const items = state.newsItems.filter(n => n.category === c.key).slice(0, 25);
    return items.length
      ? `<div class="news-group"><div class="news-group-title">${c.label}</div><ul>${items.map(newsRowHtml).join('')}</ul></div>`
      : '';
  }).join('') : `<div class="news-empty">No news yet.</div>`;
  document.querySelectorAll('.news-full').forEach(el => { el.innerHTML = grouped; });
  // Reveal the News tab only once there are rows (static/xlsx builds have none,
  // so no dead tab). The arrow-key nav already skips a `hidden` tab.
  const newsTab = document.getElementById('tabbtn-news');
  if (newsTab) newsTab.hidden = !has;
}

// Supabase/PostgREST caps a single response at the project's "Max rows" setting
// (1000 by default). The snapshots table passed that a while ago, so a plain
// select('*') silently returned a truncated, arbitrarily-ordered ~1000-row
// subset — dropping many products' most recent daily rows and breaking the
// short price-change windows (1d/7d need the very latest snapshots). Page through
// with an explicit total order so every row loads regardless of the cap. (This is
// also the "Data volume at scale" item — here it was an active correctness bug.)
async function fetchAllRows(makeQuery, pageSize = 1000) {
  const all = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: all, error: null };
}

// A total order for stable snapshot pagination: (product_id, snapshot_date) is
// unique per the schema (one reading per product per date).
const allSnapshots = () => fetchAllRows(() => state.sbClient.from('snapshots').select('*')
  .order('snapshot_date', { ascending: true }).order('product_id', { ascending: true }));

// Load every product + snapshot for the signed-in user and hand them to the
// same applyNewData() path the .xlsx loader uses. Pivots the normalized
// snapshot rows back into the aligned price[]/setVal[] arrays the app expects.
async function loadFromSupabase() {
  const [prodRes, snapRes, setRes, holdRes, alertRes, salesRes, purchasesRes] = await Promise.all([
    state.sbClient.from('products').select('*').order('release', { ascending: true }),
    allSnapshots(),
    state.sbClient.from('user_settings').select('*').maybeSingle(),
    state.sbClient.from('holdings').select('*'),
    state.sbClient.from('alerts').select('*'),
    // Sales is optional infrastructure: an older deployment without the table
    // just leaves the Realised P&L tile at €0 and the ledger's sell lines empty
    // (handled below), never throws.
    state.sbClient.from('sales').select('*'),
    // Purchases is likewise optional: an older deployment without the table leaves
    // the buy half of the Transaction Log empty (opening rows are synthesised from
    // the holdings below), never throwing.
    state.sbClient.from('purchases').select('*'),
  ]);
  if (prodRes.error) throw prodRes.error;
  if (snapRes.error) throw snapRes.error;

  const productList = prodRes.data || [];
  const snapList    = snapRes.data || [];

  // Apply saved age threshold (if any) before deriving/rendering.
  if (setRes && !setRes.error && setRes.data && setRes.data.age_threshold != null) {
    state.ageThreshold = parseFloat(setRes.data.age_threshold);
    const slider = document.getElementById('age-threshold-slider');
    if (slider) slider.value = state.ageThreshold;
    const disp = document.getElementById('age-threshold-display');
    if (disp) disp.textContent = state.ageThreshold.toFixed(1);
  }
  // Apply saved portfolio currency (tolerates a pre-migration DB with no column).
  if (setRes && !setRes.error && setRes.data && setRes.data.currency) {
    state.displayCurrency = setRes.data.currency;
    populateCurrencySelect();
  }

  // Distinct snapshot dates, chronologically.
  const newHistDates = [...new Set(snapList.map(s => s.snapshot_date))].sort();

  state.sbProductIds = {};
  state.productCmIds = {};
  state.productExpIds = {};
  state.productPromoCmIds = {};
  state.productLocked = {};
  state.productPacks = {};
  state.productPriceRef = {};
  const newHistoricalData = {};
  const newLinks = {};
  const newProducts = productList.map(p => {
    state.sbProductIds[p.name] = p.id;
    if (p.cardmarket_product_id != null) state.productCmIds[p.name] = p.cardmarket_product_id;
    if (p.cardmarket_expansion_id != null) state.productExpIds[p.name] = p.cardmarket_expansion_id;
    if (Array.isArray(p.cardmarket_promo_product_ids) && p.cardmarket_promo_product_ids.length) {
      state.productPromoCmIds[p.name] = p.cardmarket_promo_product_ids.map(Number);
    }
    if (p.price_locked) state.productLocked[p.name] = true;
    if (p.packs != null) state.productPacks[p.name] = p.packs;
    const byDate = {};
    snapList.filter(s => s.product_id === p.id).forEach(r => { byDate[r.snapshot_date] = r; });
    newHistoricalData[p.name] = {
      price:  newHistDates.map(d => byDate[d]?.price ?? null),
      setVal: newHistDates.map(d => byDate[d]?.set_value ?? null),
      // Promo card's own moving value per snapshot (fetched daily by the ingestion
      // job); deriveProducts takes the latest for the ex-promo pack economics.
      promo:  newHistDates.map(d => byDate[d]?.promo_value ?? null),
    };
    // Latest snapshot's advisory data (thin-liquidity flag + reference prices).
    const lastDate = Object.keys(byDate).sort().at(-1);
    if (lastDate) {
      const r = byDate[lastDate];
      state.productPriceRef[p.name] = {
        lowLiq: !!r.low_liquidity,
        avg: r.price_avg != null ? Number(r.price_avg) : null,
        low: r.price_low != null ? Number(r.price_low) : null,
      };
    }
    if (p.cardmarket_url) newLinks[p.name] = p.cardmarket_url;
    return {
      name: p.name, type: String(p.type).toUpperCase(), release: p.release,
      // packs (nullable) overrides the type's default booster count in
      // deriveProducts (variable-pack COLLECTION); null = use the type default.
      packs: p.packs != null ? Number(p.packs) : null,
      // promoValue is derived from the per-snapshot promo series (hist.promo) in
      // deriveProducts — no static per-product promo any more.
      boosters: null, age: null, price: null, setVal: null,
      pricePerBooster: null, svPerBooster: null, ageWeight: null, score: null,
    };
  });

  // Pivot the user's private holdings into a name-keyed map (product_id → name
  // via the id map we just built). Rows whose product no longer exists are
  // dropped. applyNewData() → renderPortfolio() reads this.
  const idToName = {};
  Object.entries(state.sbProductIds).forEach(([name, id]) => { idToName[id] = name; });
  state.holdings = {};
  const holdingCreatedAt = {};   // name → the holding row's date, for opening ledger rows
  (holdRes && !holdRes.error ? holdRes.data || [] : []).forEach(h => {
    const name = idToName[h.product_id];
    if (name) {
      state.holdings[name] = { quantity: Number(h.quantity), costBasis: Number(h.cost_basis) };
      if (h.created_at) holdingCreatedAt[name] = String(h.created_at).slice(0, 10);
    }
  });
  state.alerts = {};
  (alertRes && !alertRes.error ? alertRes.data || [] : []).forEach(a => {
    const name = idToName[a.product_id];
    if (name) state.alerts[name] = {
      type:   a.alert_type === 'fair' ? 'fair' : 'fixed',
      target: a.target_price != null ? Number(a.target_price) : null,
      pct:    a.below_pct    != null ? Number(a.below_pct)    : null,
    };
  });
  // Recorded disposals (the closed side). Rows whose product no longer exists are
  // dropped. A `sales` read error (older deployment without the table) leaves the
  // Realised P&L tile at €0 and the ledger's sell lines empty — it never blocks
  // the load.
  state.sales = [];
  (salesRes && !salesRes.error ? salesRes.data || [] : []).forEach(s => {
    const name = idToName[s.product_id];
    if (name) state.sales.push({
      id: s.id, name, quantity: Number(s.quantity),
      salePrice: Number(s.sale_price), costBasis: Number(s.cost_basis),
      soldOn: s.sold_on,
    });
  });
  // Recorded buy events (the buy half of the Transaction Log). Optional table —
  // an older deployment without it leaves this empty.
  state.purchases = [];
  (purchasesRes && !purchasesRes.error ? purchasesRes.data || [] : []).forEach(p => {
    const name = idToName[p.product_id];
    if (name) state.purchases.push({
      id: p.id, name, quantity: Number(p.quantity),
      unitPrice: Number(p.unit_price), boughtOn: p.bought_on,
    });
  });
  // Opening positions: a holding that predates the buy log has no purchase row, so
  // the ledger would miss its buy side. Reconstruct ONE opening entry per such
  // holding (full current quantity at its blended cost) so the history isn't
  // blank. These are display-only — flagged `opening`, never persisted, and not
  // individually removable (removing would desync from the holding). holdings
  // stays the source of truth for the current position; this only fills the log.
  const loggedNames = new Set(state.purchases.map(p => p.name));
  Object.entries(state.holdings).forEach(([name, h]) => {
    if (loggedNames.has(name)) return;
    state.purchases.push({
      id: 'opening-' + (state.sbProductIds[name] || name),
      name, quantity: Number(h.quantity), unitPrice: Number(h.costBasis),
      boughtOn: holdingCreatedAt[name] || new Date().toISOString().slice(0, 10),
      opening: true,
    });
  });

  // Derive metrics; keep only products that have at least one usable snapshot.
  deriveProducts(newProducts, newHistoricalData);
  const usable = newProducts.filter(p => p.price != null && p.setVal != null);

  if (!usable.length) {
    // Empty (new) account: the sample data stays on screen, so the banner has
    // to stay up — this is exactly the case where it would be mistaken for real.
    setDataSource('sample', 'Your cloud account has no products yet — add them in Data Entry, then “Save to cloud”.');
    setStatus('analysis-status', 'Signed in — no cloud data yet. Add products in Data Entry, then “Save to cloud”.', false);
    if (window.__hideAppLoader) window.__hideAppLoader();
    return;
  }
  applyNewData({ newProducts: usable, newHistoricalData, newHistDates, newLinks });
  setDataSource('cloud');
  // No "Loaded N products" pill — the boot splash covered the load, and its
  // removal signals ready; the status pill disrupted the aesthetics (the ask).
  if (window.__hideAppLoader) window.__hideAppLoader();
  loadNews();   // fire-and-forget; reveals + fills the News tab when it returns
}

// ── Demo "see it in action" illustrations ──
// Three sample SVG charts that draw on when scrolled into view, teaching the
// pitch's ideas. Illustrative data only, badged "Sample" — never a real
// product's fair price, so the demo honesty rule holds. Animation is CSS-driven,
// gated on `.in-view` (mountDemoVizzes's IntersectionObserver) and reduced-motion
// safe. The classes viz-draw/viz-fade/viz-pop/viz-grow/viz-pulse map to keyframes
// in the stylesheet; per-element timing is the inline `--d` custom property.

// Chart 1 — value density vs age, with the "normal for age" fit line and one
// under-the-line highlight (steps "value, not price" + "age moves the bar").
function scatterVizSVG() {
  const pts = [[0.3,150,'a4'],[0.5,182,'a3'],[0.8,206,'a'],[1.0,170,'a3'],[1.3,146,'a4'],[1.6,152,'a3'],
    [1.9,96,'a4',1],[2.2,150,'a3'],[2.6,140,'a'],[3.0,130,'a3'],[3.5,120,'a4'],[4.2,96,'a3'],[5.0,86,'a'],[6.0,62,'a3']];
  const col = { a:'var(--accent)', a3:'var(--accent3)', a4:'var(--accent4)' };
  const X0=66,X1=610,Y0=40,Y1=214, AX=6.5, VLO=40,VHI=215;
  const xAt=a=>X0+(a/AX)*(X1-X0), yAt=v=>Y1-((v-VLO)/(VHI-VLO))*(Y1-Y0), fitY=a=>190-21*a;
  const grid=[70,110,150,190].map(v=>`<line x1="${X0}" y1="${yAt(v).toFixed(1)}" x2="${X1}" y2="${yAt(v).toFixed(1)}"/>`).join('');
  const xl=[0,1,2,3,4,5,6].map(a=>`<text class="ax" x="${xAt(a).toFixed(1)}" y="234" text-anchor="middle">${a}${a===6?'yr':''}</text>`).join('');
  const dots=pts.map(([a,v,c,hl],i)=>{
    const x=xAt(a).toFixed(1), y=yAt(v).toFixed(1), d=(0.1+i*0.09).toFixed(2);
    const ring=hl?`<circle class="viz-pop viz-pulse" style="--d:2.1s" cx="${x}" cy="${y}" r="12" fill="none" stroke="${col[c]}" stroke-width="2"/>`:'';
    return `${ring}<circle class="viz-pop" style="--d:${d}s" cx="${x}" cy="${y}" r="${hl?6.5:6}" fill="${col[c]}" fill-opacity="${hl?1:0.85}" stroke="var(--bg)" stroke-width="1.5"/>`;
  }).join('');
  const hx=xAt(1.9), hy=yAt(96);
  return `<svg class="viz-svg" viewBox="0 0 640 244" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sample chart: value per booster versus age, with a fitted line">
    <text class="ax" x="66" y="30">value / booster</text><text class="ax" x="610" y="234" text-anchor="end">age →</text>
    <g class="grid">${grid}</g>${xl}
    <path class="viz-draw" style="--d:.8s" d="M${xAt(0).toFixed(1)},${yAt(fitY(0)).toFixed(1)} L${xAt(AX).toFixed(1)},${yAt(fitY(AX)).toFixed(1)}" pathLength="1" fill="none" stroke="var(--muted)" stroke-width="2" stroke-dasharray="6 5"/>
    ${dots}
    <g class="viz-fade" style="--d:2.4s"><rect x="${(hx+16).toFixed(0)}" y="${(hy-14).toFixed(0)}" width="182" height="34" rx="8" fill="var(--bg3)" stroke="var(--hairline)"/>
      <text x="${(hx+28).toFixed(0)}" y="${(hy+1).toFixed(0)}" font-size="12.5" fill="var(--accent4)" font-weight="600">Under the line</text>
      <text x="${(hx+28).toFixed(0)}" y="${(hy+15).toFixed(0)}" font-size="11" fill="var(--muted)">underpriced for its age</text></g>
  </svg>`;
}

// Chart 2 — actual price (draws on) vs the fair-price line, ending under fair.
function fairPriceVizSVG() {
  const price=[182,178,171,151,141,133,129,136,143,139,130], fair=[166,165,164,162,160,158,156,155,153,151,150];
  const X0=64,X1=612,Y0=40,Y1=206, LO=118,HI=192;
  const xAt=i=>X0+(i/(price.length-1))*(X1-X0), yAt=v=>Y1-((v-LO)/(HI-LO))*(Y1-Y0);
  const ln=a=>a.map((v,i)=>`${i?'L':'M'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
  const dx=xAt(price.length-1), dy=yAt(price[price.length-1]);
  const grid=[130,150,170,190].map(v=>`<line x1="${X0}" y1="${yAt(v).toFixed(1)}" x2="${X1}" y2="${yAt(v).toFixed(1)}"/>`).join('');
  const months=['Jan','','Mar','','May','','Jul','','Sep','','Now'];
  const xl=months.map((m,i)=>m?`<text class="ax" x="${xAt(i).toFixed(1)}" y="228" text-anchor="middle">${m}</text>`:'').join('');
  return `<svg class="viz-svg" viewBox="0 0 640 238" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sample chart: actual price versus fair price over time">
    <defs><linearGradient id="vfpg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity="0.20"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
    <g class="grid">${grid}</g>${xl}
    <path class="viz-fade" style="--d:1.2s" d="${ln(price)} L${X1},${Y1} L${X0},${Y1} Z" fill="url(#vfpg)"/>
    <path class="viz-fade" style="--d:.5s" d="${ln(fair)}" fill="none" stroke="var(--accent4)" stroke-width="2" stroke-dasharray="7 5"/>
    <path class="viz-draw" style="--d:.5s" d="${ln(price)}" pathLength="1" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle class="viz-pulse" style="--d:2.5s" cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="5" fill="var(--accent)"/>
    <circle class="viz-pop" style="--d:2.2s" cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="4.5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>
    <g class="viz-fade" style="--d:2.5s"><rect x="${(dx-190).toFixed(0)}" y="${(dy-44).toFixed(0)}" width="180" height="34" rx="8" fill="var(--bg3)" stroke="var(--hairline)"/>
      <text x="${(dx-178).toFixed(0)}" y="${(dy-28).toFixed(0)}" font-size="12.5" fill="var(--accent4)" font-weight="600">€130 · 13% under fair</text>
      <text x="${(dx-178).toFixed(0)}" y="${(dy-15).toFixed(0)}" font-size="11" fill="var(--muted)">a buying window</text></g>
  </svg>`;
}

// Chart 3 — 30-day change by set as diverging bars (grow from the centre line);
// green up / red down, the biggest dip flagged as a buying window.
function momentumVizSVG() {
  const rows=[['Prismatic',9],['Surging',4],['151',-3],['Obsidian',-8],['Paldea',-14],['Twilight',-18]];
  const CX=316, BAR=176, MAXABS=20, Y0=22, RH=30, H=Y0+rows.length*RH+6;
  const bars=rows.map(([name,chg],i)=>{
    const y=Y0+i*RH, w=Math.min(Math.abs(chg)/MAXABS,1)*BAR, pos=chg>=0;
    const x=pos?CX:CX-w, go=pos?'left':'right', col=pos?'var(--accent4)':'var(--accent2)';
    const dip=chg===-18;
    return `<g>
      <text class="ax" x="8" y="${y+12}">${name}</text>
      <rect class="viz-grow" style="--go:${go}; --d:${(0.15+i*0.14).toFixed(2)}s" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="16" rx="3" fill="${col}" fill-opacity="${dip?1:0.85}"/>
      <text class="viz-fade" style="--d:${(0.9+i*0.14).toFixed(2)}s" x="${(pos?CX+w+8:CX-w-8).toFixed(1)}" y="${y+12}" text-anchor="${pos?'start':'end'}" font-size="12" fill="${col}">${pos?'+':''}${chg}%${dip?' · a dip':''}</text>
    </g>`;
  }).join('');
  return `<svg class="viz-svg" viewBox="0 0 640 ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sample chart: 30-day price change by set">
    <line x1="${CX}" y1="14" x2="${CX}" y2="${H-8}" stroke="var(--hairline)"/>
    <text class="ax" x="${CX}" y="12" text-anchor="middle">30-day change</text>
    ${bars}
  </svg>`;
}

// Mount the sample charts into their placeholders and reveal-on-scroll (drawing
// them on only when reached), then *replay* the build on a slow loop so a visitor
// who scrolls past mid-build — or lingers — keeps seeing it read the product. The
// loop is JS-driven (remove/re-add .in-view, each iteration finite) rather than
// CSS `infinite`, so it never hangs the a11y settle() helper; it pauses while the
// panel is off-screen and is skipped entirely under reduced motion (the CSS then
// holds the finished charts static). Idempotent; falls back to shown-immediately
// without IntersectionObserver.
const VIZ_REPLAY_MS = 6500;   // build (~3.4s) + a beat to read, then reset & replay
function mountDemoVizzes() {
  const map = { 'demo-viz-scatter': scatterVizSVG, 'demo-viz-fair': fairPriceVizSVG, 'demo-viz-momentum': momentumVizSVG };
  Object.entries(map).forEach(([id, fn]) => {
    const el = document.getElementById(id);
    if (el && !el.dataset.mounted) { el.innerHTML = fn(); el.dataset.mounted = '1'; }
  });
  const vizzes = [...document.querySelectorAll('.demo-viz')];
  if (!('IntersectionObserver' in window)) { vizzes.forEach(v => v.classList.add('in-view')); return; }
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      const v = e.target;
      if (e.isIntersecting) {
        v.classList.add('in-view');
        if (!reduce && !v._vizTimer) {
          v._vizTimer = setInterval(() => {
            v.classList.remove('in-view');
            void v.offsetWidth;           // force reflow so the CSS animations restart
            v.classList.add('in-view');
          }, VIZ_REPLAY_MS);
        }
      } else if (v._vizTimer) {
        clearInterval(v._vizTimer); v._vizTimer = null;   // pause the loop off-screen
      }
    });
  }, { threshold: 0.25 });
  vizzes.forEach(v => io.observe(v));
}

// ── Pre-login demo ──
// Loads whatever the anon RLS policy exposes (the 3 newest release-date sets),
// derives the same metrics as the full app, groups by set, and renders read-only
// cards. Runs as the anonymous Supabase role, so it returns only the demo slice.
async function loadDemo() {
  let productList = [], snapList = [];
  try {
    const [prodRes, snapRes] = await Promise.all([
      state.sbClient.from('products').select('*'),
      allSnapshots(),   // paginated — RLS still scopes anon to the demo slice
    ]);
    if (prodRes.error) throw prodRes.error;
    if (snapRes.error) throw snapRes.error;
    productList = prodRes.data || [];
    snapList    = snapRes.data || [];
  } catch (err) {
    console.warn('Demo load failed:', err.message || err);
    reportClientError({ message: 'Demo load failed: ' + (err.message || err), stack: err.stack });
  }

  const histDatesLocal = [...new Set(snapList.map(s => s.snapshot_date))].sort();
  const hist = {};
  const demoProducts = productList.map(p => {
    const byDate = {};
    snapList.filter(s => s.product_id === p.id).forEach(r => { byDate[r.snapshot_date] = r; });
    hist[p.name] = {
      price:  histDatesLocal.map(d => byDate[d]?.price ?? null),
      setVal: histDatesLocal.map(d => byDate[d]?.set_value ?? null),
      promo:  histDatesLocal.map(d => byDate[d]?.promo_value ?? null),
    };
    return {
      name: p.name, type: String(p.type).toUpperCase(), release: p.release,
      boosters: null, age: null, price: null, setVal: null,
      pricePerBooster: null, svPerBooster: null, ageWeight: null, score: null,
    };
  });
  deriveProducts(demoProducts, hist);
  // Loose packs (type PACK) are reference data, not ranked products — keep them
  // out of the demo's set tables just as the full app keeps them out of analysis.
  const usable = demoProducts.filter(p => p.price != null && p.setVal != null && typeCategory(p.type) !== 'PACK');

  // Group by release date, newest first, keep the 3 most recent dates.
  const dates = [...new Set(usable.map(p => p.release))].sort().reverse().slice(0, 3);
  const groups = dates.map(d => ({
    date: d,
    products: usable.filter(p => p.release === d)
                    .sort((a, b) => b.svPerBooster - a.svPerBooster),
  }));
  renderDemo(groups);
  mountDemoVizzes();        // sample "see it in action" charts, revealed on scroll
  recordView('demo');      // anonymous view count for the logged-out surface
  if (window.__hideAppLoader) window.__hideAppLoader();   // demo is ready — drop the splash
}

// Longest common prefix of the product names in a set → a readable set name.
// Set display name for the demo grouping — delegates to the shared, unit-tested
// setLabel() in metrics.js so the demo and the §06/§08 comparison views name a
// set the same way.
function demoSetName(products) {
  return setLabel(products.map(p => p.name));
}

function renderDemo(groups) {
  const host = document.getElementById('demo-sets');
  if (!groups.length) {
    host.innerHTML = '<div class="demo-empty">Preview unavailable right now — sign in to view the dashboard.</div>';
    return;
  }
  host.innerHTML = groups.map((g) => {
    const dateLabel = new Date(g.date).toLocaleDateString('en-SE', { year: 'numeric', month: 'long', day: 'numeric' });
    const n = g.products.length;
    const rows = g.products.map(p => {
      const svClass = p.svPerBooster >= 150 ? 'val-excellent' : p.svPerBooster >= 80 ? 'val-good' : 'val-poor';
      return `<tr>
        <td class="product-name" title="${p.name}">${p.name}</td>
        <td>${typeBadge(p.type)}</td>
        <td class="num">${fmt(p.price)}</td>
        <td class="num">${fmt(p.setVal)}</td>
        <td class="num">${fmt(p.pricePerBooster, 1)}</td>
        <td class="num ${svClass}">${fmt(p.svPerBooster, 1)}×</td>
      </tr>`;
    }).join('');
    // Each set is a .panel with its name as the .panel-title — an <h3>, which
    // nests correctly under the section's <h2>. It used to emit its own
    // section-eyebrow <h2> per set, which flattened the outline and made each
    // set look like a top-level section of the page rather than one sample.
    return `
      <div class="panel" style="margin-bottom:24px;">
        <div class="panel-header">
          <h3 class="panel-title">${demoSetName(g.products)}</h3>
          <div class="panel-badge">${dateLabel} · ${n} product${n > 1 ? 's' : ''}</div>
        </div>
        <!-- tabindex="0" because these six columns scroll sideways on a phone
             and nothing inside the wrapper is focusable — without it the region
             cannot be scrolled by keyboard at all. Same rule as §05/§07; the
             board is exempt only because its rows carry .row-open buttons. -->
        <div class="table-wrap" style="max-height:none;" tabindex="0"
             role="group" aria-label="${demoSetName(g.products)} — tracked products">
          <table>
            <thead><tr>
              <th>Product</th>
              <th>Type</th>
              <th style="text-align:right">Price (€)</th>
              <th style="text-align:right">Set Value (€)</th>
              <th style="text-align:right">€/Booster</th>
              <th style="text-align:right">SV/Booster</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }).join('');
}

// Write the current Data Entry state (new products, entered snapshot values,
// Cardmarket links, age threshold) to Supabase, then reload from the cloud.
async function saveToSupabase() {
  if (!state.sbUser) { setStatus('entry-status', 'Sign in to save to the cloud', true); return; }
  if (!confirmSuspiciousEntries('Save to cloud')) return;
  if (!confirmIfIncomplete('Save to cloud')) return;
  const btn = document.getElementById('save-cloud-btn');
  const snapLabel = document.getElementById('snapshot-label').value.trim() || todayLabel();
  try {
    if (btn) btn.disabled = true;
    setStatus('entry-status', 'Saving to cloud…', false);

    // 1. Insert brand-new (pending) products, capturing their DB ids.
    const newOnes = state.pendingProducts.filter(p => !state.products.find(ep => ep.name === p.name));
    for (const p of newOnes) {
      const { data, error } = await state.sbClient.from('products')
        .insert({ name: p.name, type: p.type, release: p.release,
                  packs: state.productPacks[p.name] ?? null,
                  cardmarket_url: state.productUrls[p.name] || null,
                  cardmarket_product_id: state.productCmIds[p.name] ?? null,
                  cardmarket_expansion_id: state.productExpIds[p.name] ?? null,
                  cardmarket_promo_product_ids: state.productPromoCmIds[p.name]?.length ? state.productPromoCmIds[p.name] : null,
                  price_locked: !!state.productLocked[p.name] })
        .select('id').single();
      if (error) throw error;
      state.sbProductIds[p.name] = data.id;
    }

    // 2. Update Cardmarket link + product/expansion ids + price-lock on existing
    //    products (whichever the admin has touched).
    const metaNames = new Set([...Object.keys(state.productUrls), ...Object.keys(state.productCmIds), ...Object.keys(state.productExpIds), ...Object.keys(state.productPromoCmIds), ...Object.keys(state.productLocked), ...Object.keys(state.productPacks)]);
    for (const name of metaNames) {
      const id = state.sbProductIds[name];
      if (!id || newOnes.find(p => p.name === name)) continue;
      const { error } = await state.sbClient.from('products')
        .update({ cardmarket_url: state.productUrls[name] || null,
                  packs: state.productPacks[name] ?? null,
                  cardmarket_product_id: state.productCmIds[name] ?? null,
                  cardmarket_expansion_id: state.productExpIds[name] ?? null,
                  cardmarket_promo_product_ids: state.productPromoCmIds[name]?.length ? state.productPromoCmIds[name] : null,
                  price_locked: !!state.productLocked[name] })
        .eq('id', id);
      if (error) throw error;
    }

    // 3. Upsert this snapshot's entered values (one row per product per date).
    const rows = [];
    Object.entries(state.entryData).forEach(([name, d]) => {
      const id = state.sbProductIds[name];
      if (!id) return;
      if (d.price == null && d.setVal == null) return;
      rows.push({
        product_id: id, snapshot_date: snapLabel,
        price: d.price ?? null, set_value: d.setVal ?? null,
      });
    });
    if (rows.length) {
      const { error } = await state.sbClient.from('snapshots')
        .upsert(rows, { onConflict: 'product_id,snapshot_date' });
      if (error) throw error;
    }

    // 4. Persist the age-threshold setting.
    const { error: setErr } = await state.sbClient.from('user_settings')
      .upsert({ user_id: state.sbUser.id, age_threshold: state.ageThreshold });
    if (setErr) throw setErr;

    // 5. Reset the entry buffers and reload the authoritative cloud state.
    state.entryData = {};
    state.pendingProducts = [];
    await loadFromSupabase();
    renderEntryTable();
    setStatus('entry-status', '✓ Saved to cloud — ' + rows.length + ' value(s) for “' + snapLabel + '”'
               + (newOnes.length ? ', ' + newOnes.length + ' new product(s)' : ''), false);
  } catch (err) {
    console.error('Cloud save failed:', err);
    reportClientError({ message: 'Cloud save failed: ' + (err.message || err), stack: err.stack });
    setStatus('entry-status', '✕ Cloud save failed: ' + (err.message || err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Resolve ids: auto-fill missing CM ID / Exp ID from Cardmarket ──
// Invokes the `cardmarket-resolve-ids` Edge Function, which name-matches every
// product missing an id against Cardmarket's catalogue and writes the ids back
// (NULLs only — manual pins are never overwritten). Reloads so the filled ids
// show in the grid. Admin-only; enforced server-side (the function checks
// is_admin()). This is what makes bulk-adding products hands-off.
async function resolveCardmarketIds() {
  const btn = document.getElementById('resolve-ids-btn');
  if (btn) btn.disabled = true;
  setStatus('entry-status', 'Resolving Cardmarket ids…', false);
  try {
    const { data, error } = await state.sbClient.functions.invoke('cardmarket-resolve-ids');
    if (error) throw error;
    const filled = data && data.filled != null ? data.filled : 0;
    const unresolved = (data && data.unresolved) || [];
    await loadFromSupabase();
    renderEntryTable();
    let msg = `✓ Resolved ${filled} id set(s)`;
    if (unresolved.length) msg += ` — ${unresolved.length} still unmatched: ${unresolved.map(u => u.name).join(', ')} (enter by hand)`;
    setStatus('entry-status', msg, unresolved.length > 0);
  } catch (err) {
    console.error('Resolve ids failed:', err);
    reportClientError({ message: 'Resolve ids failed: ' + (err.message || err), stack: err.stack });
    setStatus('entry-status', '✕ Resolve ids failed: ' + (err.message || err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Sync catalog: cache each set's card list from Cardmarket ──
// Invokes the `cardmarket-catalog-refresh` Edge Function, which stream-reads
// Cardmarket's singles bulk file (in Supabase, bounded memory) and stores, per
// expansion id on the products, the single-card ids that make up Set Value. The
// daily ingestion job then sums over those without ever loading that file. Run
// this after saving a newly-added product's expansion id. Admin-only; the write
// boundary is enforced server-side (the function checks is_admin()).
async function syncCatalog() {
  const btn = document.getElementById('sync-catalog-btn');
  if (btn) btn.disabled = true;
  setStatus('entry-status', 'Syncing catalog from Cardmarket… (this reads a large file, ~1 min)', false);
  try {
    const { data, error } = await state.sbClient.functions.invoke('cardmarket-catalog-refresh');
    if (error) throw error;
    const n = data && data.expansions != null ? data.expansions : 0;
    const cards = data && data.cards != null ? data.cards : 0;
    setStatus('entry-status', `✓ Catalog synced — ${n} set(s), ${cards} card(s) cached`, false);
  } catch (err) {
    console.error('Catalog sync failed:', err);
    reportClientError({ message: 'Catalog sync failed: ' + (err.message || err), stack: err.stack });
    setStatus('entry-status', '✕ Catalog sync failed: ' + (err.message || err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Auth control wiring (only meaningful when SB_ENABLED) ──
function wireAuthControls() {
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
