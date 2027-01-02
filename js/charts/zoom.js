// The enlarged chart: a pan/zoom clone of any chart in a full-screen dialog,
// turned landscape on a portrait phone (native lock, or the CSS rotation with
// its touch remap).
// Declarations only: nothing here runs when the module loads (app.js runs it).

import { boardLensChart } from '../analysis/lenses.js';
import { cmpHist, cmpSvb } from './compare.js';
import { getMarketIndexChart } from './market-index.js';
import { scatterChart } from './scatter.js';
import { rangeBounds, registerRangeTarget, syncRangePills } from './time-axis.js';
import { closeOverlay, openOverlay, registerOverlayCloser } from '../core/overlays.js';
import { state } from '../core/state.js';
import { drillPriceChart, drillSvbChart } from '../drill/drill.js';
import { portfolioValueChart } from '../portfolio/value-chart.js';

// ── Chart zoom: a larger, interactive copy of an analytical chart ──
// The dense scatter / comparison lines are hard to read inline (worst on a
// phone, but the expand button is offered at every width). openChartZoom()
// clones the source Chart.js config into a full-screen dialog and turns on
// pan/zoom *there only* — pinch/wheel to zoom, drag to pan (chartjs-plugin-zoom
// + Hammer), with a Reset control — so inline charts never hijack page scroll.
// The clone shares the read-only data but takes its own dataset objects so the
// two charts' per-chart metadata can't collide, and its click/hover handlers are
// stripped so the enlarged chart never opens a nested overlay.
export let zoomChart = null;
let zoomKey = null;
// `range` names the source's chartRange key: a time-series source opens at the
// window it shows inline, and the dialog carries its own range pills. `axes`
// re-shows axes a source hides (the Portfolio chart is axeless on a phone).
// Every chart on the page has an entry — a chart too small to read on a phone
// is what the enlarged view is for.
const ZOOM_SOURCES = {
  index:      { chart: () => getMarketIndexChart(), title: () => 'Sealed Pokémon index', range: 'index' },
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
export const ZOOM_PORTRAIT_MQ = matchMedia('(max-width: 680px) and (orientation: portrait)');
export let zoomNativeLandscape = false;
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

export function openChartZoom(key) {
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
export function rebuildZoomChart() {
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
    const b = rangeBounds(state.chartRange.zoom, src.range);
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
export function closeChartZoom() {
  if (zoomChart) { zoomChart.destroy(); zoomChart = null; }
  zoomKey = null;
  exitZoomLandscape(document.getElementById('chart-zoom-modal'));
  closeOverlay('chart-zoom-modal');
}

// Wired once at start-up (app.js).
export function wireChartZoom() {
  registerOverlayCloser('chart-zoom-modal', () => closeChartZoom());
  registerRangeTarget('zoom', { rebuild: () => rebuildZoomChart() });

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
}
