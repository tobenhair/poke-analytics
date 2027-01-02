// §01 The Board — one panel, three lenses. The lens switch, the Value lens
// (updateTable), and the shared Era → Set → Product tree with its Top-N
// leaderboard that all three lenses render through.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { visibleProducts } from './filters.js';
import { renderBoardLensChart, renderMomentum, renderRelativeValue } from './lenses.js';
import { selCheckbox } from './selection.js';
import { fairPriceTrusted } from '../app.js';
import { fmt, money, typeBadge } from '../core/format.js';
import { scoreColor } from '../core/palette.js';
import { setLogoKey } from '../core/sets.js';
import { state } from '../core/state.js';
import { openDrill } from '../drill/drill.js';
import { alertFlag } from '../portfolio/alerts.js';
import { ERAS, buySignal, eraForRelease, fitConfidence, groupStats, sellSignal, setLabel, trendDirection } from '../../metrics.js';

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
export function applyBoardLens() {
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
// that re-renders the board (the render list, type/currency/age changes).
export function renderBoard() {
  if (state.boardLens === 'value')      updateTable();
  else if (state.boardLens === 'relative') renderRelativeValue();
  else                            renderMomentum();
  // Relative/Momentum also carry the set-vs-product comparison chart.
  if (state.boardLens !== 'value') renderBoardLensChart();
}
export function setBoardHint(text) {
  const el = document.getElementById('board-lens-hint');
  if (el) el.textContent = text;
}

// The board is a collapsible Era → Set → Product tree. getFiltered() still does
// the type/search/verdict filtering and the sort; the tree just nests the result
// so a long catalogue reads as an overview (era + set headline rows) before you
// drill into products. Eras render newest-first (ERAS order), sets newest-release
// first, products in getFiltered's sort order. A live search opens every group.
export function updateTable() {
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
export function renderBoardList(tbody, products, ctx) {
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
export function boardSets(products) {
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
export function isBuySignal(name) {
  return buySignal(state.historicalData[name]);
}
// The sell caution (price ran up, set value didn't follow) — mirror of the buy
// flag. Suppressed on a product that also shows a buy signal (they're opposite
// price moves, so both can't be true; the guard is belt-and-braces).
export function isSellSignal(name) {
  return sellSignal(state.historicalData[name]) && !buySignal(state.historicalData[name]);
}

// Wired once at start-up (app.js).
export function wireBoard() {
  // The board's Value / Relative / Momentum lens toggle — swaps which table is
  // shown and re-renders it (applyBoardLens), leaving the Type filter and search
  // in place across lenses.
  document.querySelectorAll('#board-lens .pill').forEach(pill => {
    pill.addEventListener('click', () => {
      state.boardLens = pill.dataset.lens;
      applyBoardLens();
    });
  });

  document.getElementById('sort-select').addEventListener('change', e => {
    state.sortKey = e.target.value;
    updateTable();
  });
}
