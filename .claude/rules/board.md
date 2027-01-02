---
paths:
  - "js/analysis/**"
  - "js/charts/market-index.js"
  - "css/responsive.css"
---

# The board and Where to start

### The board is a grouped Era → Set → Product tree

`updateTable()` renders §01 The Board as a **collapsible Era → Set → Product
tree**, not a flat list — as coverage grew (XY → present) a flat board became a
wall to scan. `getFiltered()` still does the type/search/verdict filtering and the
sort; the tree only nests the result.

**Top-N + "show all" is the default.** The board leads with the best
**`BOARD_TOP_N` (12)** products flat, in the active sort order — the quick-scan
leaderboard, generalising the "Where to start" shortlist — and a `board-more-btn`
footer row expands to the full Era→Set→Product tree (`boardShowAll` toggle). When
expanded the tree opens as a **pure era overview** (every era collapsed —
`expandedEras`/`expandedSets` start empty): ~5 era headline rows, expand an era to
its sets, a set to its products. A **live search bypasses the cap** (the tree
force-expands so every match is visible). This is a shared behaviour:
**`renderBoardList(tbody, products, ctx)`** is the body renderer for all three
lenses — it either lays out the flat Top-N + footer or delegates to
`renderGroupTree()`, so the Top-N/tree switch is identical everywhere.

- **Era is derived, not stored.** `eraForRelease(release)` (in `metrics.js`) maps
  a release date to a named era via the `ERAS` boundary table (Mega Evolution /
  Scarlet & Violet / Sword & Shield / Sun & Moon / XY, newest first) — no column,
  nothing to hand-maintain. A new era is one `ERAS` entry.
- **Headline rows show `groupStats()`** (pure, in `metrics.js`): count, mean
  SV/Booster, how many are under fair, price range — currency-correct (only the
  €-absolute range converts; the SV/Booster mean is a ratio and stays put). Sets
  group by `setLogoKey()` (SKU suffix stripped, so twin sets like Black Bolt /
  White Flare stay distinct) via `boardSets()`, newest release first; products
  keep `getFiltered()`'s sort order within a set.
- **Group rows are real disclosures.** `groupRow()` builds a `<button
  class="grp-toggle" aria-expanded>` in a colspan cell; the whole row toggles for
  the mouse, the button is the keyboard/AT target, and toggling re-renders
  (destroy-recreate, like the charts). Product rows (`productRowTr()`, class
  `grp-product`) are the unchanged nine-column leaf and open the drill-down. The
  `.grp-era`/`.grp-set` classes are built as `grp-${level}` (in the dead-code
  `CONSTRUCTED` allowlist). Tests reveal product rows with `expandBoard()` in
  `tests/local-cdn.mjs`.
- **A live search force-expands every group** so matches are visible, then returns
  to the collapsed state when cleared.
- **The grouping is a shared helper, not the board's alone.**
  `renderGroupTree(tbody, products, ctx)` does the era→set→product nesting and
  headline rows; `renderBoardList()` (the Top-N wrapper) calls it, and
  `updateTable()` and the two analytical tables (below) all call `renderBoardList`.
  `ctx` carries everything table-specific: the headline `colspan`, the pair
  of expand-state `Set`s, the `rerender` to run on toggle, whether a live
  `searching` forces every group open, an optional era `tail` summariser, and the
  `leaf` builder for a product row. `groupRow()` reads its colspan/state/rerender
  off `ctx` too. Products passed in must carry `release`/`svPerBooster`/`fairGap`/
  `price` — `groupStats()` reads them for the headline aggregates.

### Faceted filtering: combinable scope facets, live counts, saved views

The filter bar is **faceted** — every facet combines, and each discrete one shows
a live match count.

- **One predicate, one scope.** `passesScope(p, skip)` applies every *scope*
  facet — **Type** (a category), **Era** (an `ERAS` key), **Set** (a
  `setLogoKey`), and the **price / age ranges** (canonical € / years) — and
  `visibleProducts()` is just `analysisProducts().filter(p => passesScope(p, null))`.
  So a facet narrows the board *and* every chart alike (the scatter, overview,
  comparison views), not just the board. Search + verdict stay **board
  refinements** layered on in `getFiltered()`, not scope facets. The age-fit still
  reads the whole `analysisProducts()` catalogue, so scoping the display never
  moves a fair price. The `skip` argument names one facet to ignore — that's what
  powers the counts.
- **Live counts** (`refreshFacetCounts()`): each pill/option shows how many
  products it would match *given the other active facets* — `passesScope` with
  that one dimension skipped. It writes the Type pills' `.pill-count` spans, the
  `(N)` on every Era/Set/Verdict option, the "More filters" badge (count of active
  advanced facets) and the Reset control's visibility. Called from
  `applyTypeFilter()` (every facet change) and `populateEraFilter()` (data load —
  now a thin wrapper that also validates a still-selected era/set survived).
- **Two filter rows, split by what a control scopes.** **Type** and **Era** — the
  two catalogue-wide scope axes (they narrow *every* analytical surface at once via
  `passesScope`/`visibleProducts`) — are a `.filters` row at the **top of the
  Analysis tab**, above the Where-to-start answer they scope. The **board's own**
  controls — age-threshold, search, verdict, sort, and the More-filters disclosure
  — are a second `.filters` row down by the board, where they act. Only the DOM
  position differs; the ids and handlers (`#type-filters .pill`, `#era-filter`) are
  unchanged, and both rows reuse the same `.filters`/`.pill`/`.sort-select`
  components. (`.age-control` leads the board row now, so it carries **no**
  left-separator rule — a border-left with nothing before it read as a stray line.)
- **Advanced facets live behind a disclosure.** The board row keeps
  age-threshold/search/verdict/sort; **Set**, the **price/age ranges** and
  the **saved-views** control sit in `#advanced-filters`, toggled by the **More
  filters** button (`setMoreFilters()`). Kept off the primary row for
  `design-review` restraint. **`#advanced-filters` is excluded from the
  reveal-on-scroll targets** (the `targets()` filter, beside modals/`.desc-toggle`)
  — it's shown *after* the reveal ran, so as an `.rv` target it would open
  invisible; it must appear the instant it's toggled.
- **Saved views** persist a whole filter combo (type/era/set/verdict/ranges/sort/
  search/lens) to **`localStorage` under `sta-saved-views`**. `captureView()` reads
  state, `applyView()` writes it back and re-`reflectFilterControls()` + re-renders
  (opening the disclosure if the view carries an advanced facet), `renderSavedViews()`
  fills the picker. Save (name → replace-by-name), load (the picker is an action,
  not a persistent selection — it resets to blank after), delete. **Reset all
  filters** (`resetFilters()`) clears every facet + search + `boardShowAll`.
- The two ranges are canonical **€ / years** like every typed input; nothing here
  is currency-sensitive (a €-range facet compares against the stored € price), so
  `renderCurrencySensitive()` needn't refresh counts.

### The board is one panel with three lenses (Value / Relative / Momentum)

§01 The Board used to be three lookalike sections — the value board, §04
Relative Value and §06 Momentum. A first-time visitor couldn't tell which of the
three answered their question. They are now **one panel with a Value / Relative /
Momentum pill toggle** (`#board-lens`), extending the "Where to start" lens
pattern. Only the presentation changed — nothing in `metrics.js`, and each lens
keeps its own `<tbody>` (`product-tbody` / `relval-tbody` / `momentum-tbody`) and
its own render function (`updateTable` / `renderRelativeValue` / `renderMomentum`),
so all three still go through the same `renderGroupTree()` and their existing
wiring is intact.

- **`boardLens`** (`'value' | 'relative' | 'momentum'`) is the state.
  `applyBoardLens()` reflects the pills, shows the active lens's `.table-wrap`
  (the other two carry the boolean `hidden` attribute — `[hidden]{display:none
  !important}` beats `.table-wrap`'s `display`) and hides the Value-only filter
  controls (`.value-lens-ctrl` — the verdict + sort selects; Relative and
  Momentum have a fixed ranking), then calls **`renderBoard()`**, which renders
  **only the active lens** (the two hidden tables aren't pre-rendered — switching
  is a cheap re-render). Every path that re-renders the board now calls
  `renderBoard()`/`applyBoardLens()` instead of the three functions separately:
  the render list, `applyTypeFilter()`, `renderCurrencySensitive()`, and the
  age-threshold handler.
- **The shared header.** One `#board-badge` and one `#board-lens-hint` line serve
  all three — each render function writes them (value: "N products"; relative:
  the age-fit `age trend …/yr · R²`; momentum: "By deepest dip"), so the retired
  `#count-badge` and `#relval-fit-badge` ids are gone.
- **Search scopes every lens.** The `#board-search` box (and the Type filter)
  apply to all three now — `renderRelativeValue()`/`renderMomentum()` filter their
  pool by `searchTerm` and force-expand the tree when searching, matching the
  Value board. Verdict + sort stay Value-only (they're `.value-lens-ctrl`). The
  input handler sets `searchTerm` + `updateFilterChrome()` synchronously but runs
  the expensive `renderBoard()` (an O(N) tree rebuild) through a **leading+trailing
  `debounce()` (160 ms)** — so a burst of keystrokes coalesces into one rebuild
  while the first keystroke after idle stays instant; `renderBoard()` reads the
  `state.searchTerm`, so the debounced call is never stale.
- **The Relative/Momentum lenses carry a set-vs-product comparison chart**
  (`renderBoardLensChart()`, canvas `#board-lens-canvas`, hidden on Value via
  `applyBoardLens()`). It's the set-level view the collapsed tree can't give — a
  diverging horizontal bar chart of the active lens's metric, **Sets by default**
  with a `#board-chart-mode` Sets ⇄ Products toggle (`boardChartMode`). Relative
  plots **Δ vs peers** (SV/Booster minus the age-expected value, in ×, from
  `peerResiduals`); Momentum plots the **30-day price change** (%, from
  `momentum().change30d`). Sets roll up by set key (`boardSets`, matching the
  tree); positive is green, negative red — the tables' sign convention. It's
  **capped to the `BOARD_CHART_CAP` (12) biggest movers by magnitude** (dropping
  the near-zero middle so the chart shows extremes, not a wall of stubs) inside a
  height-from-row-count wrapper (`#board-lens-wrap`) in a capped scroll area
  (`.lens-chart-scroll`); the `#board-chart-cap` line captions the metric/mode.
  It re-renders inside `renderBoard()` (so it follows the type filter, search,
  currency and age-threshold like the table). Nothing new in `metrics.js` — it
  reuses `peerResiduals`/`momentum`/`boardSets`.

Each lens still keeps its own independent expand state
(`relvalExpandedEras`/`relvalExpandedSets`, `momentumExpandedEras`/
`momentumExpandedSets`, and the board's own `expandedEras`/`expandedSets`), also
leading with the flat Top-N and opening the tree (once "show all" is clicked) as a
pure era overview, and feeds the tree **product objects** (so
`groupStats()`/`boardSets()` work unchanged) plus a `leaf` builder
(`relvalRowTr()` / `momentumRowTr()`). The sort each already computed is preserved
*within* a set — for Relative Value, `peerResiduals()` returns bare `{name,…}`
objects with no release, so they're mapped back to their products for grouping via
a name→product map and a name→residual lookup keys the leaf; Momentum's rows
already carry the product, so a name→momentum map keys its leaf. Group toggles
re-render via `ctx.rerender`.

**Each lens gets the board's phone column-priority.** The `.table-wrap` mobile
rules (frozen first column + `.col-detail { display:none }` below 680px) are
general, so all three froze the product name; the Relative and Momentum lenses
also mark their non-headline columns `.col-detail` on the `<th>` **and** the leaf
`<td>` (via the `cls` arg `momentumRowTr`'s `pctCell` takes), collapsing a phone
to **Product · Δ vs peers** (Relative) and **Product · 30d · vs Peak** (Momentum).
Everything hidden stays in the drill-down these rows open. The `scroll-hint`
(`#board-scroll-hint`) is toggled by `applyBoardLens()` — shown only on the wide
9-column Value lens (Price + Fair Price can overflow a hair); the two-column
Relative/Momentum lenses fit without a swipe, so it stays hidden there.

**Momentum's columns are date-windowed, not position-windowed.** The table shows
`Price · 7d · 30d · Set Val since 1st · vs Peak`, where **7d/30d** are the price
change over the trailing 7 / 30 **calendar days** — `momentum(hist, dates)`'s
`change7d`/`change30d` (in `metrics.js`), which `computeMomentum()` feeds the
shared `histDates`. This has to be date-aware because the snapshot history mixes
a **monthly** XY/SM backfill with the **daily** Cardmarket ingest: a positional
"7 snapshots back" would be 7 days in the daily region and 7 months in the
backfilled one. `pctChangeOverDays()` picks the tracked snapshot (not the
endpoint) nearest to `latest − Nd` and accepts it only within `N/2` days, so a
monthly-only product shows `—` for 7d rather than a mislabelled month-long
change; a window renders `—` until enough history accrues. The old positional
`Δ last` (change vs the previous snapshot) and the `sinceFirst` price column were
retired — a 1-day tick is noise under daily ingest. The drill-down carries the
same pair as one **30d change** tile (7d in its subtext). `momentum()` still
returns `sinceFirst` (unused in the UI now) and remains the source of `drawdown`
+ `svSinceFirst`, two of the three Board-verdict ingredients.

### The board on a phone (column priority)

Below 680px the All Products table drops its six **`.col-detail`** columns
(Type, Set Value, €/Booster, SV/Booster, Age, Wtd. Score), freezes the product
name (`position: sticky; left: 0`), and shows a `.scroll-hint` line. This holds in
both board states: the default **flat Top-N** rows carry the same `.col-detail`
column priority, and when expanded the grouped **Era/Set headline rows wrap** on a
phone (`.grp-stats` becomes a block) so even the era overview never forces a
two-dimensional swipe. Reasons a future change should preserve:

- The measurement it fixes: 9 columns are **1,098px wide in a 356px window**, so
  a phone saw only the name and type, with **Fair Price — the north-star answer
  — starting at x=392** and no hint the table scrolled. With the detail columns
  gone the swipe is 448px, and Fair Price lands beside the frozen name.
- **Adding a board column means deciding whether it is `.col-detail`** — mark it
  on *both* the `<th>` and the `<td>` in `updateTable()`, or the columns
  misalign on a phone. Everything hidden must stay reachable in the drill-down.
- **Stacking order is load-bearing**: the sticky header row is `z-index: 2`, so
  frozen body cells must be `1` and the frozen header cell `3`. Equal values let
  the first body cell paint over the column labels.
- **There is no click-to-sort on `thead th`** — there never was. The `cursor:
  pointer` and hover highlight that implied one are gone, and the board's
  explainer no longer promises it. Sorting is `#sort-select`. If you add header
  sorting, restore both affordances with it.
- **Two more phone tweaks live in the `≤460px` block.** (1) The type scale's two
  smallest steps are lifted a notch by *redefining the tokens*
  (`:root { --text-2xs; --text-xs }`) — the ~10px mono stat/eyebrow labels were
  below comfortable reading; redefining the tokens (not per-element `font-size`)
  keeps everything on-scale and past `check:design-tokens`. (2) The Where-to-start
  pick name is let to **wrap** instead of truncating — the `.row-open` button
  carries its own `white-space:nowrap`/ellipsis (right for the board), so the
  override is scoped to `.pick-name .row-open`, and the competing rank/score
  numbers drop a step so the name wins the row.
- **The biggest display headings step down on a phone** so they read as headings,
  not billboards: `.modal h2` (drill-down + chart-zoom + the info dialogs) goes to
  `--display-md` at ≤680px — modals are effectively full-screen there — and the
  header `h1` and demo `.hero-title` each drop a step at ≤460px (the hero then
  fits on one line). Only the largest Bebas headings were touched; body/label
  type is unchanged.

### The sealed index sits above the filters

`#market-index` (`renderMarketIndex()`, `js/charts/market-index.js`) is the first
section of the Analysis tab, above the Type/Era row. The filters don't scope it,
so below them it would look filtered. It says so in one line. It is context, not
the answer, so it must stay short: `tests/a11y.spec.mjs` holds `#overview-deals`
under 700px on desktop with the index showing (about 691 now, so there is almost
no room to grow). The changes per type and era sit behind a disclosure, and show
changes only, because groups can start on different dates. A group whose last
level is from another day than the whole index shows its own date, and one more
than 14 days behind is left out: a 5-product group that loses one price gets no
more levels, so its old change would sit beside current ones for months. With no index
in the data (the offline workbook, the sample data) the section is hidden,
heading included. The maths is in `metrics.md`, "Sealed index".

### The "Where to start" block is the Analysis tab's answer

`renderOverview()` renders the **Where to start** shortlist above the four
numbered sections — the tab's single answer, with the sections as its evidence.
It replaced two rival top-lists (a "Best deals" overview ranked by fair-price gap
and a §01 "Top Picks" ranked by score): a first-time user couldn't tell which to
trust, and for a *settled* product the two are identical anyway (age weight 1, so
`score == SV/Booster`). It derives nothing new and follows `activeType` (via
`visibleProducts()`), so it is in the render list **and**
`applyTypeFilter()`.

One shortlist, four **lenses** (`startLens`, a pill toggle at `#start-lens`) —
three buy-side and one exit-side: **Safe pick** (age-weighted `score`, the default
and conservative pick), **Best deal** (`fairGap`, headline **% under fair**),
**Best value** (`svPerBooster`, headline **× multiple**), and **Consider selling**
(the sell-side mirror, see below). Every buy card shows all three buy signals with
the active lens lit (`startMetrics`), and the headline figure follows the lens
(`startPrimary`) so a fair-price % and a value multiple never share a slot. A **new
set** (age weight < 1) is flagged ⚠ with its `age weight → score` inline
(`.pick-flag` + the `.is-new` accent rule) wherever a *buy* lens ranks it — under
**Safe** it appears only if its *penalised* score still earns a top-`START_COUNT`
spot, which is exactly what the age penalty is for; under **Deal/Value** it
surfaces the raw-signal leaders it naturally tops. Both live in
`js/analysis/overview.js`.

Its one honesty rule survives: **when `fairPriceTrusted()` is false the Deal lens
must not rank by the fair price** — it falls back to Safe and says so in the lead.
A ranking built on a number the rest of the page disregards would be the most
damaging kind of wrong here.

**The Consider-selling lens** is the exit-side "Where to start" — the sell
shortlist, ranked worst-first (most sell-worthy at the top) by the pure
**`sellStrength(p, fairTrusted)`** in `metrics.js`. It blends the two exit signals
the app already derives: how far a product sits **over** fair price (`fairGap`,
counted only when trusted and ≥ `SELL.OVER_FAIR_MIN` = `VERDICT.OVER_SOFT`) plus an
**un-backed run-up** (`SELL.RUNUP_WEIGHT × change30d`, counted only when the
`sellSignal` run-up flag is set and the 30-day move is positive). `recomputeFit()`
stashes each product's `runUp`/`change30d` so the sort comparator needn't recompute
momentum. It is **catalogue-wide** (ranks `visibleProducts()`, not just holdings)
and lists **only genuine candidates** (`sellStrength > 0`) — a fairly-priced, quiet
product doesn't belong on a "consider selling" list, so the lens shows an explicit
empty state when nothing qualifies. Its **honesty rule mirrors the buy side**: when
`fairPriceTrusted()` is false the over-fair term drops to 0 inside `sellStrength`,
so the ranking falls back to run-ups alone (never asserting a fair claim) and the
lead says so — the same stance as `sellSignal` and the Deal→Safe fallback. Two
render differences from a buy card, both in `startCard`: the **medal tint is
dropped** (rank 1 is the most sell-worthy, not a "best pick" winner) and the young-
set ⚠ flag is suppressed (it's a buy-side note about the score); the card body uses
`sellMetrics(p)` (over/under fair · 30d move · the run-up tag) and a red
(`--accent2`) headline via `startPrimary`. Guarded by unit tests on `sellStrength`
and an a11y case that pins the lens copy, the candidates-or-empty-state branch, and
the no-medal rule.
