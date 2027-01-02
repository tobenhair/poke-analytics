// §02 Age vs Value: the scatter with its fitted expected-value-for-age line,
// highlighting the cross-filter selection; a point opens its drill-down.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { visibleProducts } from '../analysis/filters.js';
import { CATEGORY_COLOR, COLOR } from '../core/palette.js';
import { state } from '../core/state.js';
import { openDrill } from '../drill/drill.js';
import { TYPE_CATEGORIES, typeCategory } from '../../metrics.js';

export let scatterChart = null;
export function renderScatterChart() {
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
