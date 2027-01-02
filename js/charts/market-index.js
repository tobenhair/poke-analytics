// The sealed index at the top of the Analysis tab: one level for the whole
// market, its 1d / 7d / 30d change, a short chart, and the same changes per
// product type and era behind a disclosure. The maths is sealedIndexGroups() in
// metrics.js. It is the whole catalogue and a ratio, so neither the filters nor
// the display currency re-render it: it is in renderAll() only.
// Declarations only: nothing here runs when the module loads (app.js runs it).

import { analysisProducts } from '../app.js';
import { chgSpan, escHtml, fmt } from '../core/format.js';
import { COLOR, alpha } from '../core/palette.js';
import { state } from '../core/state.js';
import { sealedIndexGroups, typeLabel } from '../../metrics.js';
import { registerRangeTarget, timePoints, timeTooltipTitle, timeXScale } from './time-axis.js';

let chart = null;
let startMs = null;   // the index's first and last level: its range windows stay
let endMs = null;     // between them, also when the newest snapshots have no level

// A group whose last level is further behind the whole index than this is left
// out: an old change would sit beside current ones for months.
const GROUP_MAX_LAG_MS = 14 * 86400000;

export const getMarketIndexChart = () => chart;

// '2026-08-01' → '1 Aug 2026' (UTC, so the day never shifts).
function shortDate(iso) {
  const d = new Date(iso);
  const month = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
  return `${d.getUTCDate()} ${month} ${d.getUTCFullYear()}`;
}

// A type's name as its filter pill spells it, so the two can't drift.
function typeName(key) {
  const pill = document.querySelector(`#type-filters .pill[data-type="${key}"]`);
  return pill ? pill.firstChild.textContent.trim() : typeLabel(key);
}

export function renderMarketIndex() {
  const { all, types, eras } = sealedIndexGroups(analysisProducts(), state.historicalData, state.histDates);
  if (chart) { chart.destroy(); chart = null; }
  startMs = all ? Date.parse(all.start) : null;
  endMs = all ? Date.parse(all.asOf) : null;
  // No index before August 2026 (the offline workbook, the sample data): the
  // section goes, heading included. The data-source banner says why.
  document.getElementById('market-index').hidden = !all;
  if (!all) return;

  document.getElementById('index-level').textContent = fmt(all.level, 1);
  document.getElementById('index-base').textContent = `100 = ${shortDate(all.start)}`;
  document.getElementById('index-changes').innerHTML =
    `1d ${chgSpan(all.change1d)} · 7d ${chgSpan(all.change7d)} · 30d ${chgSpan(all.change30d)}`;
  document.getElementById('index-asof').textContent = `As of ${shortDate(all.asOf)} · ${all.count} products`;

  renderGroups([...types.map(g => ({ name: typeName(g.key), index: g.index })),
                ...eras.map(g => ({ name: g.label, index: g.index }))], all.asOf);
  drawChart(all.values);
}

// Changes only, never levels: each group is 100 on its own start date. A group
// whose last level is from another day says so, or is left out if it is too old.
function renderGroups(allGroups, asOf) {
  const groups = allGroups.filter(g => Date.parse(asOf) - Date.parse(g.index.asOf) <= GROUP_MAX_LAG_MS);
  document.getElementById('index-groups-btn').hidden = !groups.length;
  if (!groups.length) setGroupsOpen(false);
  document.getElementById('index-groups-tbody').innerHTML = groups.map(({ name, index }) => `
    <tr>
      <td>${escHtml(name)}${index.asOf === asOf ? '' : `<span class="index-stale">as of ${shortDate(index.asOf)}</span>`}</td>
      <td class="num">${chgSpan(index.change1d)}</td>
      <td class="num">${chgSpan(index.change7d)}</td>
      <td class="num">${chgSpan(index.change30d)}</td>
    </tr>`).join('');
}

function drawChart(values) {
  const font = { family: 'DM Mono', size: 10 };
  const x = timeXScale({ color: COLOR.axis, font }, 'index');
  // Flat date labels: slanted ones would take half of a chart this short.
  Object.assign(x.ticks, { minRotation: 0, maxRotation: 0 });
  chart = new Chart(document.getElementById('index-chart'), {
    type: 'line',
    data: {
      datasets: [{
        label: 'Sealed index',
        // Only dates with a level: the axis starts at the index's first day, and
        // a date with too few prices is bridged by the line.
        data: timePoints(values).filter(p => p.y != null),
        borderColor: COLOR.blue, backgroundColor: alpha(COLOR.blue, 0.10),
        tension: 0.4, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.blue, borderWidth: 2, fill: true,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: {
          title: timeTooltipTitle,
          label: ctx => ` ${ctx.dataset.label}: ${fmt(ctx.parsed.y, 1)}`,
        } },
      },
      scales: {
        x,
        y: {
          grid: { color: 'rgba(255,255,255,0.05)' },
          ticks: { color: COLOR.axis, font, autoSkipPadding: 8, callback: v => fmt(v, 1) },
        },
      },
    },
  });
}

function setGroupsOpen(open) {
  document.getElementById('index-groups').hidden = !open;
  document.getElementById('index-groups-btn').setAttribute('aria-expanded', String(open));
}

// Wired once at start-up (app.js).
export function wireMarketIndex() {
  registerRangeTarget('index', { charts: () => [chart], first: () => startMs, last: () => endMs });
  const btn = document.getElementById('index-groups-btn');
  btn.addEventListener('click', () => setGroupsOpen(btn.getAttribute('aria-expanded') !== 'true'));
}
