---
paths:
  - "js/drill/**"
  - "js/core/sets.js"
---

# The drill-down

- **The drill-down opens from every product surface, not just the board.** The
  Where-to-start shortlist builds the same `.row-open` button; the board's
  Relative and Momentum lenses do too (whole row clickable
  + the named button as the keyboard target, `#relval-tbody`/`#momentum-tbody`
  carry `cursor: pointer`); the Age-vs-Value scatter (§03) opens a point's
  product via Chart.js `onClick`/`onHover` (the age-fit line's points carry no
  `name`, so the line is inert). Any new product listing should keep this — open
  `openDrill(name)` from a real control.
- **`openDrill()` shows the overlay *before* it builds the body.** Order matters:
  it sets `#drill-title` (the accessible name focus lands on), calls
  `openOverlay('drill-modal')`, then `renderDrill()`. The two `responsive`
  Chart.js canvases must be created against a *visible* container — one built
  while the dialog is still `display:none` measures 0×0, and from some entry
  points (opening off the scatter's own canvas click) never gets a resize
  callback, so it renders blank. Rendering after the overlay is visible sizes
  every chart. Don't move the render back ahead of the open.
- **The drill-down header is an always-on set-identity block (`#drill-identity`),
  with the set logo (TCGdex) as a best-effort upgrade.** `renderDrillIdentity(p)`
  (formerly `renderDrillLogo`) *always* renders a designed identity — a
  category-tinted left accent (`categoryColor(p.type)`, set inline exactly as
  `.drill-verdict` sets its tone colour), the **set name** as a mono label
  (`#drill-set-name`), and the **type badge** (`#drill-type-badge`, via
  `typeBadge()`) — so a product is **never a blank title** and the block carries
  **zero third-party-image rights** (Phase 0 of the sealed-photos item — see
  `docs/sealed-product-photos-research.md`). The **logo swaps in over the
  set-name text** only when it loads: `ensureSetLogos()` fetches
  `api.tcgdex.net/v2/en/sets` once per session (lazily, on the first drill-down),
  caches a normalised `set name → logo base URL` map, and swallows every failure;
  the set name is derived from the **product's own name** (`setLogoKey()` strips
  the SKU suffix — *not* a release-date grouping, which would merge twin sets
  sharing a date like **Black Bolt / White Flare** into one mislabelled group
  matching no logo). `#drill-logo`'s `src` is set to `base + '.png'` and un-hidden
  only on `onload` (which also hides the set-name text) — guarded on
  `drillProduct` so a late fetch can't paint onto another product. A set whose app
  name differs from TCGdex's (or that TCGdex hasn't added yet) is pinned in
  **`SET_LOGO_ALIASES`** (normalised app name → normalised TCGdex name) — the one
  place to fix a future mismatch. Any miss (offline, blocked, CORS, unmatched set,
  404) leaves the **set-name text identity** as the fallback — **never a broken
  image**. Logos are **hotlinked, not re-hosted** (a deliberate licensing choice);
  the footer carries the non-affiliation + TCGdex attribution notice. Tests stub
  `api.tcgdex.net` → `[]` in `tests/local-cdn.mjs` (hermetic; the smoke spec pins
  `#drill-logo` hidden **and** the set-name + type badge visible). Sealed-product
  *photos* (a real box photo, Phase 1) remain unbuilt — no source cleanly licenses
  the images for commercial redisplay, so the path is a self-hosted, admin-uploaded
  photo per product (see `docs/sealed-product-photos-research.md` and
  `IMPLEMENTATION.md` #9).
- **The What-If sandbox lives in the drill-down**, always scoped to the product
  on screen — it is *not* an Analysis section. The markup (same ids: `sv-slider`,
  `price-slider`, `out-svb`/`out-score`/`out-signal`, `scenario-reset`, …) sits
  in a `.modal-section` of `#drill-modal`; `renderDrill()` sets `scenarioProduct
  = p.name` then calls `initScenario()`. There is no product picker (the old
  `#scenario-product-select` and `populateScenarioSelect()` are gone). The
  `scenarioOutcome()` math in `metrics.js` is unchanged.

- **The drill-down price chart carries a dashed 30-day moving average** — a faint
  gold `borderDash` "30-day avg" line (`renderDrillPriceChart()`), the slow
  smoother the Aug-2026 derivative-indicator study validated (daily box returns
  are anti-persistent noise, so a mean is the right filter and short-horizon
  oscillators over-fit). It reads whether today sits rich/cheap vs its own
  trailing month, on the same series the board ranks. The math is the pure,
  unit-tested **`movingAverageSeries(prices, dates, windowDays=30, minPoints=10)`**
  in `metrics.js`: a **calendar-defined** trailing window (like `pctChangeOverDays`,
  so it survives the mixed monthly/daily cadence), emitting a point only where the
  window holds ≥`minPoints` samples spanning ≥ half the window — so it never draws
  a fake-smooth mean across the sparse monthly backfill or off a handful of
  just-started daily points, and fills in as daily history deepens (absent on the
  6-snapshot static workbook, which the smoke spec pins). **Average-of-an-average,
  by design and disclosed:** the daily price it smooths is *already* Cardmarket's
  `(trend+avg)/2` blend, and `trend` is an EMA-like smoother — so this is a second
  smoothing (extra lag), acceptable for a slow *reference* line but the reason it
  stays presentational. It must **not** be folded into the stored/ranked price
  (a mean of a blend compounds lag into the number everyone reads — the
  maintainer-gated Phase B in `IMPLEMENTATION.md` item 16, deliberately not built).
  Currency-correct like the other price series (converted in the dataset builder).
