---
paths:
  - "metrics.js"
  - "js/app.js"
  - "js/analysis/**"
  - "js/drill/**"
  - "tests/unit/metrics.test.mjs"
---

# Metrics, scoring and fair price

## Metrics & scoring (the analytical core)

The pure math lives in **`metrics.js`** (imported by `index.html` and unit-tested in `tests/unit/`). The functions take every dependency as a parameter — no DOM, no app globals — so `index.html` passes its live state (`products`, `ageThreshold`) in at each call site. Change a formula or constant *here*, once.

- Boosters per product type: **BOX = 36, ETB = 9, BUNDLE = 6**, plus the pack-count variants **ETB10 = 10, ETB8 = 8, BUNDLEDISPLAY = 60, PACK = 1** — all read from the **`PRODUCT_TYPES`** registry in `metrics.js` (`boostersFromType()`). A new product form is a registry entry (booster count + `category`), not a code change scattered across the app. **`COLLECTION` is the exception to the fixed-count rule** — a Premium/Special Collection ships a *varying* number of packs, so its count is **per-product**: a product's own `packs` field overrides the type default via **`resolveBoosters(product)`** (used by `deriveProducts()` and the `recomputeFit()` fallback, and mirrored in `scripts/validate-workbook.mjs`). `boostersFromType('COLLECTION')` returns a fallback default (4) only; the real value comes from `packs`. The `packs` override works for any type (a harmless manual correction) but only COLLECTION *requires* it. `typeCategory()` maps each type to its filter/colour **bucket** (`BOX`/`ETB`/`BUNDLE`/`COLLECTION`/`PACK`) — the ETB variants group under ETB, the Bundle variants under BUNDLE, COLLECTION is its own bucket (purple `--accent5`/`COLOR.purple`) — and `typeLabel()` gives the short badge text. Filtering and per-type chart colour always go through `typeCategory(p.type)`, never a raw `p.type` compare; `index.html`'s `typeBadge()` / `CATEGORY_COLOR` are the single render helpers.
- **Price / Booster** = (price − promo) ÷ boosters. A **promo card** bundled into a product (an ETB's stamped promo, say) isn't part of the set's singles, so its value inflates the price against the boosters it's judged on — and a promo card has its own *moving* market price, so it is **tracked per snapshot, not typed once**. The admin enters the promo single's Cardmarket id — or a **comma-separated list of ids** when a product bundles more than one promo (`products.cardmarket_promo_product_ids`, a `bigint[]`, the Data Entry "Promo IDs" column); the daily ingestion job fetches each card's **avg30** (the same basis as Set Value) and writes their **sum** into **`snapshots.promo_value`** (a single scalar — we track only the combined amount to exclude, not per-card values), which the loaders pivot into a `hist.promo[]` series (the workbook mirrors it as an optional per-snapshot `Promo Value (€)` column in *Historical Data*). `deriveProducts()` takes the **latest** non-null promo from that series and **subtracts it from price for the pack economics**. `appliedPromo(promoValue, price)` in `metrics.js` normalises it to `[0, price)` so a bad/oversized value can never zero the boosters; `p.price` stays the full price (portfolio/alerts/display) and `p.promoValue` holds the applied latest promo. `fairPrice()` inverts the ex-promo fit then **adds the promo back**, so the fair price stays comparable to the full live price (a fairly-priced product reads gap 0). **SV / Booster** = Set Value ÷ (Price/Booster) — the core value-density metric (higher is better), on the ex-promo basis. *(This replaced the old static `products.promo_value`, which went stale as the promo card's price moved.)*
- **Age Weight** = `calcAgeWeight(age, ageThreshold)`, a 0–1 penalty for products younger than `ageThreshold` (default **1 year**; slider range 0.5–3).
- **Wtd. Score** = SV/Booster × Age Weight — the primary ranking metric.

`recomputeScores(products, ageThreshold)` recomputes each product's `ageWeight` and `score` from the current `ageThreshold`, and **must run before the first render** — it is the render list's first step (`renderAll()`, which start-up and `applyNewData()` both run) — otherwise the initial view uses the scores baked into the source data (this was a real, fixed bug). `svPerBooster` is threshold-independent.

**Buy / sell momentum flags** — two mirror signals off the last two tracked snapshots, both pure in `metrics.js`. `buySignal(hist)` (the 💰 board flag, `i-deal`, gold `.buy-flag`) fires when price dropped ≥5% while set value held (a possible mispricing *down*). `sellSignal(hist)` (the sell-caution flag, `i-trend-up`, red `.sell-flag`, `isSellSignal()` also requires `!buySignal`) is the exact inverse — price **rose** ≥5% while set value did **not** follow (an un-backed run-up, a possible mispricing *up*). Both are momentum-only and make **no fair-price claim**, so they stay honest when the fit is weak/suppressed — the sell-side mirror of the buy signal's honesty rule. The "meaningfully over fair price" sell case is already carried by the **verdict** (tone `bad` → "Over fair price" / "Overpriced for age"); `sellSignal` covers the run-up the verdict can't see. `verdict()` takes an optional `runUp` flag (default false, so existing callers are unchanged) that adds an "un-backed run-up" clause to a `bad` verdict, or surfaces a neutral "Un-backed run-up" label when there's no trusted fair anchor. The drill-down's `renderDrillIngredients()` shows a "Momentum signal" line only when one of the two fires.

`metrics.js` also carries the **data-quality guards** — `snapshotGaps()` (skipped months in the snapshot cadence) and `typeOutliers()` (same-set SV/Booster consistency; a product far off its release siblings likely has the wrong Type). They surface as an advisory strip above the Data Entry table (`renderEntryQuality()`, `#entry-quality`) and as non-blocking warnings in `scripts/validate-workbook.mjs` — advisory in both places, never blocking.

### Fair price, and how it says what it's worth

`fitConfidence(r2)` in `metrics.js` turns the age fit's R² into a band —
**strong fit / moderate fit / rough estimate**. Two rules hold it together:

- **The board shows the word, the drill-down shows the number.** A bare
  "R² 0.39" reads as more authoritative than a weak fit deserves.
- **`fitConfidence().trusted` must mean exactly what `fairPriceTrusted()` means**
  (both are `r2 >= FAIR_PRICE_MIN_R2`), or the board could label a price
  "moderate fit" while the verdict is quietly ignoring it. A unit test pins the
  boundary from both sides.

The word is a button opening `#method-modal` — the method has to be reachable
without a hover, which a `title` never is on touch.

**Old sets get *no* fair price — a moving, fit-derived age limit.** `fitConfidence`
is a *global* trust gate (is the whole fit good enough?); separately, the fair
price is the fit **inverted** (`setVal × boosters ÷ expected SV/Booster`), and for
the oldest sets — where the downward fit has decayed toward zero — that division
amplifies ordinary fit noise into a meaningless figure (a €5k vintage box showing
a €50k "fair price"; ~28% of the live catalogue sits in this zone). Vintage sealed
is collector-priced and genuinely off the value-density line, so **`fairPrice()`
suppresses the number rather than guess** once the fit's expected SV/Booster falls
below `FAIR_PRICE_MIN_EXPECTED_FRAC` (0.25) of its **intercept** (the value at the
young, reliable end). Crucially the threshold is a fraction of the *current* fit,
**not a hardcoded age** — and `recomputeFit()` re-runs on every data load — so the
implied age limit **moves automatically as the catalogue grows and the fit
refits**. `fairPriceMaxAge(fit)` exposes that limit in years (pure, derived from
the fit); the drill-down's Fair Price tile shows `beyond age model (~N yr)` in
place of a number for a suppressed product, and the board/verdict fall back to the
momentum signals (fairGap is null, so no fair claim is made). This is deliberately
*suppression, not a clamp*: an unreliable number we don't show beats a plausible-
looking one we can't stand behind.

**Data maturity — the per-product companion, and where we stop.** `fitConfidence`
is a *global* signal (one age fit for the whole catalogue); it says nothing about
whether *this* product's own inputs have settled. A new release's set value is
typically elevated just after launch and drifts down until the set leaves print,
so its fair price is both less settled and biased a little high — and until now
nothing flagged that. The **`dataMaturity(hist, dates)`** pure helper reports the
raw facts a buyer needs — snapshot depth, tracked span, and the peak-to-trough
**swing** of price and set value (peak-to-trough, not net, so a value that ran up
and back still reads as unsettled) — rendered by `renderDrillMaturity()` in the
drill-down's *"How settled is this data?"* section. **The deliberate design
decision: this informs, it does not adjust.** It never feeds the verdict or the
fair price (unlike the weak-fit path, which does neutralise the verdict) — the
call on how much risk a young product carries is the buyer's, so we give the true
data and let them make it. A directional maturity haircut on the fair price was
considered and explicitly deferred for that reason.

## Sealed index

`sealedIndex(products, historicalData, histDates, opts)` answers "is sealed
Pokémon up or down?" with one price index, 100 on `INDEX.BASE` (2026-08-01, the
first day of daily ingestion). `sealedIndexGroups()` runs the same function per
product type and per era. Pass `analysisProducts()`: the function does not remove
loose packs itself, it only never makes PACK a type.

- **Every product counts the same, and moves are averaged geometrically.** Equal
  weight stops a few vintage boxes from dominating. An arithmetic mean would
  drift upward on noise: +20% then back is not a gain.
- **It is chain-linked.** Each date's move covers only products in the basket, so
  a listing that joins or leaves doesn't move the level.
- **A move beyond ×1.5 or ÷1.5 waits for the next price to agree.** The data has
  had a false −91% day. A real jump counts in full one price late; an artefact
  never counts. History is never revised for it.
- **A new product joins once two prices in a row agree**, so a bad first price
  can't enter. A real jump between its first two prices is therefore not counted.
- **A missing price is carried for up to 14 index dates**, as a zero move. After
  that the product drops out, and returns like a new one, without a jump. Only
  dates with at least `MIN_PRODUCTS` prices count towards the 14.
- **A date with too few prices has no level (`null`).** It needs `MIN_PRODUCTS`
  prices and at least half the basket, so a partial ingestion can't set the level.
  Below `MIN_PRODUCTS`, nothing changes that date. Below half the basket, missing
  products still count the miss; otherwise a basket that lost most of its
  products for good would never recover.
- **The 1d / 7d / 30d changes use `pctChangeOverDays()`** on the non-null levels
  and run up to `asOf`, which can be older than the last snapshot date.
- **A group can start later than the whole index**, and is 100 on its own `start`.
  Two levels are comparable only when their `start` is the same.
- **The UI hides a group whose `asOf` is more than 14 days behind the whole
  index.** A group of exactly `MIN_PRODUCTS` members stops getting levels as soon
  as one price goes missing, and its last level would otherwise look current.

It tracks price only, not Set Value, and has no liquidity filter. It is a ratio,
so the display currency doesn't affect it. It describes the market and is not a
buy signal for any product.
