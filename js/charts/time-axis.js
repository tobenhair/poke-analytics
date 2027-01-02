// The shared time x-axis for every time-series chart, and the 7D…All range pills.
// Declarations only: nothing here runs at import time except building constants.

import { state } from '../core/state.js';

// ── Time-series x-axis: position points by real elapsed time ──
// The snapshot history mixes a monthly backfill (large day gaps between the
// first samples) with the daily Cardmarket ingest, so a category x-axis — one
// evenly-spaced slot per sample — squashed the early months together and
// stretched the recent days apart. Every continuous time series instead plots
// on a real time axis: each point carries its snapshot's timestamp as x, so the
// horizontal spacing is proportional to the actual days between samples. A long
// gap simply draws a straight (interpolated) line to the next sample. These
// helpers are shared by the comparison views, the drill-down price/SV charts and
// the Portfolio value chart so none can drift.
function histTimes() { return state.histDates.map(d => Date.parse(d)); }

// Zip a per-snapshot value array (aligned to histDates) into {x: timestamp, y}
// points for a time axis. Nulls are kept as {x, y:null} so spanGaps can bridge
// them (that bridge is the interpolation across a long gap).
export function timePoints(values) {
  const ts = histTimes();
  return values.map((v, i) => ({ x: ts[i], y: v == null ? null : v }));
}

// Format a millisecond timestamp as the compact YYYY-MM-DD shown on every date
// axis/tooltip (UTC, so a snapshot's date never shifts a day by local timezone).
function fmtDateTick(ms) {
  const d = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

// The shared time x-scale for continuous line charts: a linear axis over the
// snapshot timestamps (`bounds:'data'` pins the first/last sample to the edges,
// as the category axis did), its ticks labelled as dates. `ticksStyle` carries
// the per-chart colour/font; the date callback + rotation are merged on top.
export function timeXScale(ticksStyle, rangeKey) {
  const b = rangeBounds(rangeKey ? state.chartRange[rangeKey] : 0, rangeKey);
  return {
    type: 'linear', bounds: 'data', min: b.min, max: b.max,
    grid: { color: 'rgba(255,255,255,0.05)' },
    ticks: Object.assign({}, ticksStyle, {
      callback: v => fmtDateTick(v), maxRotation: 45, minRotation: 45, autoSkipPadding: 16,
    }),
  };
}

// Tooltip title for a time-axis chart: the hovered point's date (the linear axis
// would otherwise title the tooltip with the raw timestamp number).
export function timeTooltipTitle(items) {
  return items && items.length ? fmtDateTick(items[0].parsed.x) : '';
}

// ── Time-range pills (7D · 30D · 6M · 1Y · All) ──
// Every time-series chart carries a `.range-pills[data-range=<key>]` group; the
// chosen window lives in chartRange[key] (days, 0 = all) and is applied as the x
// axis' min/max — the data itself is untouched. Chart.js sizes the y axis from
// only the points inside the x bounds, so a short window rescales to what's in
// view. The window is anchored on the latest snapshot and never reaches back
// past the first one, so a range longer than the history just shows it all. A
// chart that covers less than the history registers its own ends (`first`, `last`).
// Keys: index (the sealed index), hist / svb (§03/§04), portfolio, drill (both
// drill-down charts), zoom (the enlarged clone). Session-only state; each re-render reads it.
const TIME_RANGES = [['7D', 7], ['30D', 30], ['6M', 182], ['1Y', 365], ['All', 0]];

const DAY_MS = 86400000;

// `key` names the chart the window is for: a target's `first()` / `last()`
// replace the history's first / last date.
export function rangeBounds(days, key) {
  if (!days) return { min: undefined, max: undefined };
  const ts = histTimes().filter(Number.isFinite);
  if (!ts.length) return { min: undefined, max: undefined };
  const target = RANGE_TARGETS[key];
  const max = target?.last?.() ?? Math.max(...ts);
  const first = target?.first?.() ?? Math.min(...ts);
  return { min: Math.max(first, max - days * DAY_MS), max };
}

// What each key drives: `charts()` returns the live chart(s) to re-window in
// place, or `rebuild()` re-creates the view (the enlarged chart — the zoom plugin
// pins its limits on first use). `first()` and `last()` are optional: the
// chart's own first and last date in ms, when it covers less than the history.
// Features register their own; resolved lazily, because the charts are created
// later.
const RANGE_TARGETS = {};

export function registerRangeTarget(key, target) { RANGE_TARGETS[key] = target; }

function buildRangePills() {
  document.querySelectorAll('.range-pills[data-range]').forEach(group => {
    const key = group.dataset.range;
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', 'Time range');
    group.innerHTML = TIME_RANGES.map(([label, days]) =>
      `<button class="pill" type="button" data-days="${days}">${label}</button>`).join('');
    syncRangePills(key);
  });
}

export function syncRangePills(key) {
  document.querySelectorAll(`.range-pills[data-range="${key}"] .pill`).forEach(btn => {
    const on = Number(btn.dataset.days) === state.chartRange[key];
    btn.classList.toggle('active', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function setChartRange(key, days) {
  state.chartRange[key] = days;
  syncRangePills(key);
  const target = RANGE_TARGETS[key];
  if (!target) return;
  if (target.rebuild) { target.rebuild(); return; }
  const b = rangeBounds(days, key);
  target.charts().forEach(c => {
    if (!c) return;
    c.options.scales.x.min = b.min;
    c.options.scales.x.max = b.max;
    c.update();
  });
}

// Fill every pill group and wire the one delegated click listener.
export function initRangePills() {
  buildRangePills();
  document.addEventListener('click', e => {
    const btn = e.target.closest('.range-pills .pill');
    if (!btn) return;
    setChartRange(btn.closest('.range-pills').dataset.range, Number(btn.dataset.days));
  });
}
