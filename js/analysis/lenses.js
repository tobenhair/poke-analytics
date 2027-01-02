// The board's Relative and Momentum lenses, and the set-vs-product bar chart
// they carry.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { boardSets, renderBoardList, setBoardHint } from './board.js';
import { visibleProducts } from './filters.js';
import { selCheckbox } from './selection.js';
import { fmt, money, typeBadge } from '../core/format.js';
import { COLOR } from '../core/palette.js';
import { state } from '../core/state.js';
import { openDrill } from '../drill/drill.js';
import { momentum, peerResiduals } from '../../metrics.js';

// ── The Relative/Momentum comparison chart ──────────────────
// A diverging horizontal bar chart of the active lens's metric, rolled up so you
// can compare whole releases at a glance — the set-level view the collapsed tree
// can't give. Relative plots **Δ vs peers** (SV/Booster minus the expected-for-
// age value, in ×); Momentum plots the **30-day price change** (%). Sets mode
// (default) means each product's metric over its set (by set key, matching the
// board tree); Products mode ranks products. Positive is green, negative red —
// the same sign convention as the tables. Capped to the strongest movers so the
// height stays bounded (see CAP); the scroll area holds the rest.
export let boardLensChart = null;
const BOARD_CHART_CAP = 12;   // biggest movers shown; the rest scroll
function shortProductName(name) {
  return name.replace(' Booster Box', '').replace(' Booster Bundle', '')
             .replace(' Elite Trainer Box', '').replace(' ETB', '');
}
export function renderBoardLensChart() {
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

// linearFit() now lives in metrics.js (imported above) and additionally
// returns R² — the fit-confidence signal used by the fair price. The age-fit
// line and each product's fair price are computed once per data load in
// recomputeFit() and read by the board, scatter and relative-value views.
export function renderRelativeValue() {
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

// The math lives in metrics.js (momentum()); this wrapper just resolves the
// product's history from the app state.
export function computeMomentum(name) {
  return momentum(state.historicalData[name], state.histDates);
}
export function renderMomentum() {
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

// Wired once at start-up (app.js).
export function wireLenses() {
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
}
