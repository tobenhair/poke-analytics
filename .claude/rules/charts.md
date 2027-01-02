---
paths:
  - "js/charts/**"
  - "js/drill/drill.js"
  - "js/portfolio/value-chart.js"
  - "js/analysis/lenses.js"
---

# Charts

- **Time-series line charts are continuous — no default point markers.** The
  Price-History (§03) and SV/Booster-Trend (§04) comparison lines, the drill-down
  price + SV/Booster charts, and the Portfolio value chart all set
  `pointRadius: 0` with `pointHoverRadius: 5`: a clean line by default, and a
  point surfaces only where you hover a date (the interaction mode is `'index'`,
  so the whole date lights up with the tooltip — the Collectr pattern). The
  scatter (§02) is exempt — it *is* a point cloud (age vs value), where the marks
  are the data. Any new time-series line should follow the `pointRadius: 0` /
  `pointHoverRadius` convention.

- **Time-series charts use a real time x-axis, not a per-sample category axis.**
  The snapshot history mixes a monthly backfill (large day gaps) with the daily
  Cardmarket ingest, so a category axis — one evenly-spaced slot per sample —
  squashed the early months and stretched the recent days. The same four charts
  (§03/§04 comparison lines, the drill-down price + SV/Booster charts, the
  Portfolio value chart) instead plot **`{x: timestamp, y}` points on a `linear`
  x-axis** via the shared `timePoints()`/`timeXScale()`/`timeTooltipTitle()` +
  `fmtDateTick()` helpers (defined once, above `createCompareView`), so spacing is
  proportional to the actual days between samples and a long gap draws a straight
  (interpolated, `spanGaps:true`) line to the next sample. `bounds:'data'` pins
  the first/last sample to the edges; the linear ticks/tooltip are date-formatted
  by the callback (no date-adapter library needed). The data arrays carry no
  category `labels`, so **every dataset on these charts must be `{x,y}` points**
  (a plain number array would be indexed 0,1,2… on a linear axis) — including the
  drill-down's flat fair-price/band lines and the chart-zoom clone (it copies the
  options + datasets, so the time axis comes along for free). The scatter (§02, x
  = age) and the board-lens bar chart are not time series and are untouched. This
  relies on **`histDates` being chronological** (see `cloud.md`).
- **Every time-series chart carries 7D · 30D · 6M · 1Y · All range pills.**
  A `.range-pills[data-range=<key>]` container (filled by `initRangePills()` at
  start-up; one delegated click listener) sits with each: the sealed index
  (`index`), §03 (`hist`), §04 (`svb`), the Portfolio value chart (`portfolio`), one group in the drill-down
  driving **both** its charts (`drill`), and the enlarged view (`zoom`). The
  window is session state in `chartRange[key]` (days, 0 = All) and is applied as
  the x-axis `min`/`max` by `timeXScale(ticksStyle, rangeKey)` — the data is
  untouched, and Chart.js sizes the y-axis from only the points inside the x
  bounds, so a short window rescales. `rangeBounds()` anchors on the latest
  snapshot and clamps to the first, so a range longer than the history equals
  All. **A chart that covers less than the history registers its own ends**:
  `registerRangeTarget(key, { charts, first: () => ms, last: () => ms })`. Without
  `first` the sealed index's 6M and 1Y would open on empty months before August
  2026; without `last` its 7D would be empty once the newest snapshots have too
  few prices for a level. The key
  therefore goes along to `rangeBounds(days, key)` everywhere, and the enlarged
  view passes its *source's* key. A pill click updates the live chart in place (`setChartRange()` →
  `RANGE_TARGETS`); re-renders read the state. The enlarged view opens at the
  source's window (`ZOOM_SOURCES[k].range`) and a range change there
  **rebuilds** the clone (`rebuildZoomChart()`) rather than tweaking options —
  the zoom plugin pins its `'original'` limits on first use. A new time-series
  chart should pass a range key to `timeXScale` and add a container.
- **A comparison view with nothing to draw shows no chart** (§03/§04, at
  first, after Clear, or when the filters hide every selected product). `createCompareView()`
  destroys the chart and hides the canvas, range pills and expand button, leaving
  the hint in the chip row. An empty Chart.js time axis starts at 0 and would
  label every tick 1970-01-01.
- **The sealed index chart is short on purpose** (`js/charts/market-index.js`,
  80px on desktop, 96px when stacked), so Where to start stays near the top. Its
  date labels are flat, because slanted ones would take half the height. It drops
  the dates with no level, so the axis starts at the index's first day. It is in
  `renderAll()` only: neither the filters nor the currency can change it.
- **On a phone the Portfolio value chart drops its axes (Collectr pattern) but
  stays inside its card — drill-down charts keep their axes.** Below 680px only
  the **Portfolio value chart** loses its axis labels: it's the hero "what's my
  collection worth" chart, its current-value tiles sit right above it, so the axis
  is redundant. Axes off is done in JS: `chartAxelessOnMobile(scales)` (a helper
  beside `renderPortfolioValueChart`) returns the same `scales` object with every
  scale `display:false` when `isNarrowViewport()`
  (`matchMedia('(max-width:680px)')`), and passes it through unchanged on desktop.
  It wraps the `scales:` literal in **only `renderPortfolioValueChart`**. A
  `display:false` scale takes no layout space, so the plot fills the card's width
  (the mobile wrap also drops its side padding to 0). The destroy-recreate pattern
  re-evaluates it on every render, so rotating across the breakpoint picks up the
  right axes on the next re-render. The scatter/compare charts and the two
  drill-down charts are **not** wrapped — they keep axes at every width (and the
  zoom-clone test reads `chart-zoom-canvas.scales`, so those must stay). The
  **drill-down price + SV/Booster charts deliberately keep their axes** — they're
  analytical (read a price on a date) and there is **no hover on touch**, so with
  axes gone a phone user had nothing to read the values against (the reported
  "looks odd / can't read them" regression); they stay within the modal padding
  (on a phone the modal's **horizontal** padding is the `--pad-x` token = 12px
  and the overlay gutter 8px — the design-token side padding, not a bespoke
  value — which already gives them near-full width; the drill-down's nested
  cards `.set-identity` / `.drill-verdict` / `.drill-stat` use `--pad-x-tile`,
  and `.set-identity` reserves a `padding-right` on a phone so its type badge
  never slides under the ✕) with no `.drill-chart` bleed. **A full-viewport bleed was
  tried and reverted** on both surfaces: the chart's opaque plot area, pushed
  outside its card onto the differently-toned page background, read as an odd
  floating block — and the only scrollbar-safe way to reach the viewport edge
  (negative margins cancelling the `.wrapper`/modal padding, never `100vw`, which
  includes the scrollbar and trips the 320px reflow contract) still left that
  seam. Keep charts inside their card/modal. The portfolio wrap's desktop
  `padding`/`max-height` live in CSS (`#portfolio-value-chart-wrap` /
  `#portfolio-value-chart`), not inline styles, so the media query can override
  them.
- **Every chart expands to a full-screen, zoomable dialog.** Charts are hard to
  read inline (worst on a phone), so **every** Chart.js chart carries a
  `.chart-expand-btn` (the `#i-expand` sprite), offered at every width — the
  sealed index, the §02 scatter, §03/§04 comparison charts, the board-lens bar chart, the Portfolio
  value chart (hidden while there is no chart) and both drill-down charts (in a
  `.modal-section-head` beside the heading). A new chart adds a button and a
  `ZOOM_SOURCES` entry. `openChartZoom(key)` (`ZOOM_SOURCES` maps each key → a
  getter for the live Chart.js instance, a `title()`, an optional `range` key
  and `axes:true` to re-show axes a source hides — the axeless phone Portfolio
  chart; the compare views come via the
  `getChart()` on `createCompareView`'s return) builds a clone into
  `#chart-zoom-modal`: same `type`, the labels reused and each dataset
  shallow-copied (so the two charts' per-chart `_meta` can't collide, while the
  read-only data arrays are shared), `maintainAspectRatio:false` so it fills the
  70vh `.chart-zoom-body`, and `onClick`/`onHover` stripped so the enlarged chart
  never opens a nested overlay. `.chart-zoom-body canvas { max-height:none }`
  escapes the global 220px canvas cap. Build the clone *after* `openOverlay`
  (same visible-container rule as the drill-down charts).
  **Pan/zoom lives only on the clone:** the clone's options add a `zoom` plugin
  block (wheel + pinch zoom, drag/touch pan, `mode:'xy'`) — `chartjs-plugin-zoom`
  + Hammer.js, two more pinned CDN libs loaded after Chart.js (Hammer first; the
  plugin UMD auto-registers against the global `Chart`). Inline charts carry no
  `zoom` config, so they never hijack page scroll; `.chart-zoom-body` sets
  `touch-action:none` so the gesture goes to the plugin, and `#chart-zoom-reset`
  calls `zoomChart.resetZoom()`. **The clone's `zoom` block also sets `limits`**
  (`x`/`y` both `min:'original', max:'original'`) so a pan/zoom can never expose
  axis space beyond the data — these charts hold no negative prices/values, and a
  negative or empty axis just reads as confusing when zooming. You can still zoom
  *in* freely; you just can't pan/zoom *out* past the original data extent. Because
  zoom sets fractional axis bounds, the
  scatter's y-tick callback rounds (`Math.round(v)+'×'`) so a zoomed view can't
  show `214.99999…×`. `tests/smoke.spec.mjs` pins open→tall-canvas→plugin-
  registered→`zoom()` narrows the range→reset→Escape-close; `tests/local-cdn.mjs`
  serves both libs from `node_modules` and asserts their versions match the CDN
  tags (like Chart.js/xlsx). The service worker caches them for free (cdnjs is
  already a `CACHEABLE_HOST`).
  **Overlays stack:** the enlarged view opens *over* the drill-down, so
  `#chart-zoom-modal` sits **after** `#drill-modal` in the DOM (equal z-index →
  DOM order paints it on top, and `topOverlay()` picks the last open one for
  Escape/the focus trap), and `openOverlay()` keeps the return-focus target **per
  overlay** (`modalReturnFocus` is a Map) so closing the top one returns to its
  own opener while the drill-down stays open.
  **Landscape on a phone.** On a narrow portrait screen
  (`ZOOM_PORTRAIT_MQ`) `enterZoomLandscape()` turns the enlarged view landscape
  until it closes. It adds `.zoom-rotated` first (CSS lays the dialog out
  100vh × 100vw and rotates it 90° about its top-left corner — the only route on
  iOS, which has no orientation-lock API), then tries the native route —
  `requestFullscreen()` + `screen.orientation.lock('landscape')` (Android/PWA) —
  and keeps the class either way — the rotation CSS is scoped to a portrait viewport, so it lifts itself only once the screen has *actually* turned (a `lock()` that resolves without rotating, as headless Chromium's does, keeps the fallback); `exitZoomLandscape()` undoes either,
  and leaving native fullscreen (back gesture) closes the view. The rotation is
  scoped by a portrait media query, so a phone turned physically gets the plain
  full-screen landscape layout (`max-height:500px` landscape block) instead, and
  the clone is rebuilt on that media change. Chart.js maps touches through
  `getBoundingClientRect()`, which a rotation breaks, so the clone carries the
  **`rotatedEvents`** plugin (a `beforeEvent` remap: canvas x = clientY − top,
  y = right − clientX); Hammer's pinch/pan would read the wrong axes, so they are
  **off while rotated** (the range pills still zoom in time, and the hint/Reset
  adapt). `tests/smoke.spec.mjs` pins the rotation, a tap landing on the right
  point, and the drill-down nested open/close/focus-return.
