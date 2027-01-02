// The Portfolio value-over-time chart: the current holdings valued at every
// snapshot against the flat cost basis (axes dropped on a phone).
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.
//
// ── Portfolio value over time (the change chart) ──
// Values the current holdings at every tracked snapshot (portfolioValueSeries)
// and plots that trajectory against the flat cost-basis line, so unrealised P&L
// reads as a trend. Currency-aware via money()/the active FX rate; wired through
// renderPortfolio() so it updates on load, data reload, holding edits and
// currency changes. One Chart.js instance in the destroy-and-recreate pattern.

import { isNarrowViewport } from '../app.js';
import { registerRangeTarget, timePoints, timeTooltipTitle, timeXScale } from '../charts/time-axis.js';
import { money } from '../core/format.js';
import { fxRate } from '../core/fx.js';
import { COLOR, alpha } from '../core/palette.js';
import { state } from '../core/state.js';
import { portfolioValueSeries } from '../../metrics.js';

// Given a Chart.js `scales` object, hide every scale on a narrow viewport (each
// scale display:false takes no space, so the plot fills the width); pass through
// unchanged on desktop.
function chartAxelessOnMobile(scales) {
  if (!isNarrowViewport()) return scales;
  const out = {};
  for (const k of Object.keys(scales)) out[k] = { ...scales[k], display: false };
  return out;
}

export let portfolioValueChart = null;

export function renderPortfolioValueChart() {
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

// Its range pills re-window the chart. Wired once at start-up (app.js).
export function wireValueChart() {
  registerRangeTarget('portfolio', { charts: () => [portfolioValueChart] });
}
