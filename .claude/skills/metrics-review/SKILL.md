---
name: metrics-review
description: Use whenever you touch the analytical core — the scoring math, the booster constants, calcAgeWeight/recomputeScores/deriveProducts, the age threshold, or any render function that shows a derived metric. Guards the correctness of the numbers the whole dashboard exists to show, and the ordering invariant (scores must be recomputed before the first render) that has already caused a real bug. Load BEFORE changing metric logic, and run the checklist before committing.
---

# Metrics review — the numbers must be right, and in the right order

Everything in this app serves one purpose: rank sealed products by value. If
the scoring math is wrong, or runs at the wrong time, the whole dashboard lies
convincingly. This skill guards that core.

## The fixed definitions (don't quietly change these)

- **Boosters per type** — `boostersFromType()`, read from the `PRODUCT_TYPES`
  registry: `BOX = 36`, `ETB = 9`, `BUNDLE = 6`, plus the pack-count variants
  `ETB10 = 10`, `ETB8 = 8`, `BUNDLEDISPLAY = 60`, `PACK = 1`. These are physical
  facts about the products; changing one silently reprices everything. A new
  product form is a new entry in `PRODUCT_TYPES` (booster count + a `category`),
  not a new formula. **`COLLECTION` breaks the fixed-count rule on purpose** — its
  pack count varies per product, so a product's own `packs` field overrides the
  type default via **`resolveBoosters(product)`** (what `deriveProducts()` calls,
  not `boostersFromType()` directly). `boostersFromType('COLLECTION')` is a
  fallback (4) only. When you touch booster resolution, go through
  `resolveBoosters()` so the `packs` override is honoured.
- **Type vs category** — `typeCategory()` maps each type to its filter/colour
  bucket (`BOX`/`ETB`/`BUNDLE`/`COLLECTION`/`PACK`); several types share one (ETB/ETB10/ETB8
  → ETB, BUNDLE/BUNDLEDISPLAY → BUNDLE). `activeType` is a *category*, so all
  filtering and per-type chart colour goes through `typeCategory(p.type)`, never
  a raw `p.type === 'BOX'` comparison. `typeLabel()` is the short badge text.
- **Price / Booster** = (price − promo) ÷ boosters. The promo is the latest
  tracked value of any bundled promo card, normalised by `appliedPromo()`;
  `p.price` stays the full price, and `fairPrice()` adds the promo back.
- **SV / Booster** = Set Value ÷ (Price / Booster) — the core value-density
  metric, higher is better. It is a value-for-money ×multiple, **not** a euro
  amount, and it is **threshold-independent**.
- **Age Weight** = `calcAgeWeight(age)` — a 0–1 penalty for products younger
  than `ageThreshold` (default **1 year**; slider 0.5–3).
- **Wtd. Score** = SV/Booster × Age Weight — the primary ranking metric.

If you change a formula, change it in the shared **`deriveProducts()`** helper
(used by both the xlsx and Supabase loaders) so the two paths can't drift — not
in one loader.

## The ordering invariant (this was a real, fixed bug)

`recomputeScores()` recomputes each product's `ageWeight` and `score` from the
current `ageThreshold`, and **must run before the first render**. It is the
render list's first step (`renderAll()` in `js/app.js`, after the SV/Booster
divisor), and both start-up and `applyNewData()` render only through that list,
so every render sees fresh scores. Keep it first.

Skip it and the initial view shows the scores baked into the source data
instead of the ones for the active threshold. The `ageWeight`/`score` written
inside `deriveProducts()` are provisional — `recomputeScores()` is the source
of truth for the rendered values. `svPerBooster` is threshold-independent, so
it is *not* recomputed there.

## The render-wiring invariant

Rendering is a **state + render-function** pattern: app state in the one
`state` object of `js/core/state.js` (`state.activeType` — the global type filter, `sortKey`, `ageThreshold`, …)
plus render functions (`updateTable`, `updateKPIs`, `renderOverview`,
`renderScatterChart`, `renderRelativeValue`, `renderMomentum`, `initScenario`, …)
and the §03/§04 comparison controllers (`cmpHist`/`cmpSvb`, built by
`createCompareView()`; `wire()` once at start-up, `refresh()` from the render
list and on type-filter change). Chart.js instances are destroyed and recreated
on each re-render.

**A new view that reads the data goes in the render list** (`renderAll()` in
`js/app.js`), which start-up and `applyNewData()` both run — so it renders on
first load and after every data load. (Before the index.html split this was two
lists kept in step by hand, the most common footgun when adding a metric view.)
If the view also follows the filters or the currency, add it to
`applyTypeFilter()` / `renderCurrencySensitive()` too. Its controls go in its
feature's `wire…()`.

## Checklist before committing a metrics change

1. **Constants intact?** Booster counts in `PRODUCT_TYPES` (36/9/10/8/6/60/1)
   unchanged unless that's the explicit intent; a new type is a registry entry.
2. **Formula in the shared helper?** Derivation lives in `deriveProducts()`,
   once — not duplicated per loader.
3. **Recompute ordering?** If anything affects `ageWeight`/`score`, does
   `recomputeScores()` still run first in the render list (`renderAll()`), before
   any view?
4. **Threshold behaviour?** Moving the age-threshold slider updates weighted
   scores and re-ranks, but leaves `svPerBooster` unchanged.
5. **Render wiring?** Any new render function is in the render list
   (`renderAll()`), and its Chart.js instance is destroyed before recreation.
6. **Spot-check a number.** Pick one product and verify Price/Booster,
   SV/Booster, Age Weight, and Wtd. Score by hand against the definitions above.

## Verifying

Serve locally (`python3 -m http.server 8000`). Load, then reload after the
workbook loads, and confirm the ranking is stable and matches a hand
calculation. Drag the age-threshold slider and confirm weighted scores move but
SV/Booster doesn't. `npm run test:e2e` confirms the render pipeline still runs
end-to-end without errors.
