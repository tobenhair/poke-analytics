// §03 Price History and §04 SV/Booster Trend: the shared comparison-view
// controller (Products ⇄ Sets ⇄ Eras, capped series, legend toggles) and its
// two instances.
// Declarations only: nothing here runs when the module loads (app.js runs it).

import { visibleProducts } from '../analysis/filters.js';
import { toggleSelection } from '../analysis/selection.js';
import { registerRangeTarget, timePoints, timeTooltipTitle, timeXScale } from './time-axis.js';
import { symFmt } from '../core/format.js';
import { curMeta, fxRate } from '../core/fx.js';
import { COLOR, COMPARE_CAP, COMPARE_PALETTE, alpha } from '../core/palette.js';
import { state } from '../core/state.js';
import { boostersFromType, groupEras, groupSets, meanSeries } from '../../metrics.js';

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

    if (chart) { chart.destroy(); chart = null; }
    // Nothing to draw: no chart, range pills or expand button, only the hint in
    // the chip row. An axis without points would start at 0, which is 1970.
    const canvas = el(cfg.canvasId);
    const empty = !datasets.some(d => d.data.length);
    canvas.closest('.chart-panel').hidden = empty;
    canvas.closest('.panel').querySelector('.chart-expand-btn').hidden = empty;
    if (empty) return;

    const scales = Object.assign(
      { x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, cfg.rangeKey) },
      mode === 'product' ? cfg.productScale(hasExtra) : cfg.setScale(),   // set + era share the roll-up (per-booster) axis
      extraScales
    );

    chart = new Chart(canvas, {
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

  // Wired once at start-up (app.js); the render list draws it (refresh).
  function wire() {
    registerRangeTarget(cfg.rangeKey, { charts: () => [chart] });   // its range pills re-window it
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
  }

  return { wire, refresh, syncSelection, getChart: () => chart };
}
// §06 Price History — price per product, in the active display currency (set
// mode rolls up as average price-per-booster, since a raw average across a box
// and a bundle is meaningless). The line builders convert € → the active
// currency; the axes/tooltip then label the already-converted values with
// symFmt. refresh() re-runs the builders, so a currency switch re-converts.
export const cmpHist = createCompareView({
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

// Derive the exact divisor per product from the products array itself:
// divisor = setVal / svPerBooster — guarantees chart values match the table exactly
export let svbDivisor = {};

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
export const cmpSvb = createCompareView({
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

// The SV/Booster chart's per-product divisor (set value ÷ SV/Booster), rebuilt on
// every data load.
export function rebuildSvbDivisor() {
  Object.keys(svbDivisor).forEach(k => delete svbDivisor[k]);
  state.products.forEach(p => {
    if (p.setVal && p.svPerBooster) svbDivisor[p.name] = p.setVal / p.svPerBooster;
  });
}
