// ============================================================
// Unit tests for the shared metrics module
// ============================================================
// The pure scoring/derivation functions in metrics.js are the analytical core
// the whole dashboard exists to show. index.html imports the same file, so
// these assertions guard the numbers on the live page — not a copy. Run with
// `npm run test:unit` (node --test); wired into `npm test` and CI.
//
// No DOM and no build step: these functions take every dependency as a
// parameter, so they import and run directly under Node.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  boostersFromType,
  resolveBoosters,
  typeCategory,
  typeLabel,
  PRODUCT_TYPE_CODES,
  calcAgeWeight,
  recomputeScores,
  deriveProducts,
  appliedPromo,
  linearFit,
  expectedSvPerBooster,
  fairPrice,
  fairPriceMaxAge,
  FAIR_PRICE_MIN_EXPECTED_FRAC,
  fairAlertTarget,
  FAIR_PRICE_MIN_R2,
  momentum,
  movingAverageSeries,
  trendDirection,
  buySignal,
  sellSignal,
  SELL_SIGNAL_PRICE_RISE,
  SELL_SIGNAL_SV_STALL,
  sellStrength,
  SELL,
  dataMaturity,
  ERAS,
  eraForRelease,
  groupStats,
  BUY_SIGNAL_PRICE_DROP,
  BUY_SIGNAL_SV_HOLD,
  peerResiduals,
  scenarioOutcome,
  SCENARIO_SIGNAL,
  snapshotGaps,
  SNAPSHOT_GAP_DAYS,
  typeOutliers,
  TYPE_OUTLIER_RATIO,
  verdict,
  VERDICT,
  setLabel,
  groupSets,
  groupEras,
  meanSeries,
  concentrationShares,
  rebalanceSuggestions,
  OVER_EXPOSED_SHARE,
  portfolioValueSeries,
  portfolioValueChange,
  realisedPnL,
  buildLedger,
  fitConfidence,
  FIT_BANDS,
  INDEX,
  sealedIndex,
  sealedIndexGroups,
} from '../../metrics.js';

// ── boostersFromType: the fixed physical constants ──────────────
test('boostersFromType returns the fixed booster counts', () => {
  assert.equal(boostersFromType('BOX'), 36);
  assert.equal(boostersFromType('ETB'), 9);
  assert.equal(boostersFromType('ETB10'), 10);
  assert.equal(boostersFromType('ETB8'), 8);
  assert.equal(boostersFromType('BUNDLE'), 6);
  assert.equal(boostersFromType('BUNDLEDISPLAY'), 60);
  assert.equal(boostersFromType('PACK'), 1);
});

test('COLLECTION is a distinct, variable-pack category', () => {
  assert.equal(typeCategory('COLLECTION'), 'COLLECTION');
  assert.equal(boostersFromType('COLLECTION'), 4);   // fallback default only
  assert.ok(PRODUCT_TYPE_CODES.includes('COLLECTION'));
});

test('resolveBoosters: per-product packs overrides the type default', () => {
  // A COLLECTION with an explicit pack count uses it, not the fallback 4.
  assert.equal(resolveBoosters({ type: 'COLLECTION', packs: 6 }), 6);
  // Blank / non-positive / missing packs fall back to the type default.
  assert.equal(resolveBoosters({ type: 'COLLECTION' }), 4);
  assert.equal(resolveBoosters({ type: 'COLLECTION', packs: 0 }), 4);
  assert.equal(resolveBoosters({ type: 'COLLECTION', packs: null }), 4);
  // The override works for any type (a harmless manual correction).
  assert.equal(resolveBoosters({ type: 'BOX', packs: 30 }), 30);
  assert.equal(resolveBoosters({ type: 'BOX' }), 36);
});

test('boostersFromType returns null for an unknown type', () => {
  assert.equal(boostersFromType('SINGLE'), null);
  assert.equal(boostersFromType(''), null);
  assert.equal(boostersFromType(undefined), null);
});

// ── typeCategory: variants group under their filter/colour bucket ──
test('typeCategory maps each type to its filter bucket', () => {
  assert.equal(typeCategory('BOX'), 'BOX');
  assert.equal(typeCategory('ETB'), 'ETB');
  assert.equal(typeCategory('ETB10'), 'ETB');   // pack-count variants → ETB
  assert.equal(typeCategory('ETB8'), 'ETB');
  assert.equal(typeCategory('BUNDLE'), 'BUNDLE');
  assert.equal(typeCategory('BUNDLEDISPLAY'), 'BUNDLE'); // display → BUNDLE
  assert.equal(typeCategory('PACK'), 'PACK');
  assert.equal(typeCategory('SINGLE'), null);
});

// The four category codes must themselves be valid types (typeBadge in
// index.html renders a rebalance suggestion's category through the same path).
test('every filter category is also a valid type code', () => {
  for (const cat of ['BOX', 'ETB', 'BUNDLE', 'PACK']) {
    assert.ok(PRODUCT_TYPE_CODES.includes(cat), `${cat} is a type code`);
    assert.equal(typeCategory(cat), cat);
  }
});

// ── typeLabel: short badge text, raw code when unknown ──
test('typeLabel gives the short badge label', () => {
  assert.equal(typeLabel('BOX'), 'BOX');
  assert.equal(typeLabel('ETB10'), 'ETB·10');
  assert.equal(typeLabel('BUNDLEDISPLAY'), 'DISPLAY');
  assert.equal(typeLabel('PACK'), 'PACK');
  assert.equal(typeLabel('SINGLE'), 'SINGLE'); // unknown → raw code
});

// ── calcAgeWeight: 0–1 youth penalty vs the threshold ───────────
test('calcAgeWeight is full weight at or above the threshold', () => {
  assert.equal(calcAgeWeight(1, 1), 1.0);   // exactly at threshold
  assert.equal(calcAgeWeight(2.5, 1), 1.0); // above threshold
  assert.equal(calcAgeWeight(5, 3), 1.0);
});

test('calcAgeWeight scales linearly below the threshold', () => {
  assert.equal(calcAgeWeight(0.5, 1), 0.5);
  assert.equal(calcAgeWeight(1.5, 3), 0.5);
  assert.equal(calcAgeWeight(0.75, 1), 0.75);
});

test('calcAgeWeight floors at 0.10 for very new products', () => {
  assert.equal(calcAgeWeight(0, 1), 0.10);
  assert.equal(calcAgeWeight(0.01, 1), 0.10); // below the floor → clamped
  assert.equal(calcAgeWeight(0.10, 1), 0.10); // exactly the floor
});

test('calcAgeWeight rounds to two decimals', () => {
  // 0.333.../1 rounds to 0.33
  assert.equal(calcAgeWeight(1 / 3, 1), 0.33);
});

// ── recomputeScores: threshold-dependent ageWeight + score ──────
test('recomputeScores mutates ageWeight and score from the threshold', () => {
  const products = [
    { age: 0.5, svPerBooster: 40 }, // young → penalised
    { age: 5,   svPerBooster: 20 }, // old   → full weight
  ];
  recomputeScores(products, 1);
  assert.equal(products[0].ageWeight, 0.5);
  assert.equal(products[0].score, 20.0); // 40 × 0.5
  assert.equal(products[1].ageWeight, 1.0);
  assert.equal(products[1].score, 20.0); // 20 × 1.0
});

test('recomputeScores re-ranks when the threshold changes but leaves svPerBooster alone', () => {
  const products = [{ age: 1.5, svPerBooster: 100 }];
  recomputeScores(products, 1);
  assert.equal(products[0].ageWeight, 1.0);   // 1.5 >= 1
  assert.equal(products[0].score, 100.0);
  recomputeScores(products, 3);
  assert.equal(products[0].ageWeight, 0.5);   // 1.5 / 3
  assert.equal(products[0].score, 50.0);
  assert.equal(products[0].svPerBooster, 100); // untouched
});

// ── deriveProducts: raw inputs + latest snapshot → metrics ──────
// Use a release far in the past so the provisional (3-year) age weight is a
// deterministic 1.0 regardless of when the test runs; that isolates the
// time-independent price/value math.
function box(name, price, setVal) {
  return {
    products: [{ name, type: 'BOX', release: '2000-01-01' }],
    hist: { [name]: { price: [price], setVal: [setVal] } },
  };
}

test('deriveProducts computes price/booster, sv/booster and score', () => {
  const { products, hist } = box('Old Box', 360, 720);
  const errors = deriveProducts(products, hist);
  assert.deepEqual(errors, []);
  const p = products[0];
  assert.equal(p.boosters, 36);
  assert.equal(p.price, 360);
  assert.equal(p.setVal, 720);
  assert.equal(p.pricePerBooster, 10);   // 360 / 36
  assert.equal(p.svPerBooster, 72);      // 720 / 10
  assert.equal(p.ageWeight, 1.0);        // released in 2000 → older than 3y
  assert.equal(p.score, 72.0);           // 72 × 1.0
});

test('deriveProducts prices a COLLECTION on its per-product pack count', () => {
  // 5-pack collection at €50, set value €200 → €10/booster, SV/Booster 20.
  const products = [{ name: 'Premium Coll', type: 'COLLECTION', packs: 5, release: '2000-01-01' }];
  const hist = { 'Premium Coll': { price: [50], setVal: [200] } };
  deriveProducts(products, hist);
  const p = products[0];
  assert.equal(p.boosters, 5);            // the entered packs, not the fallback 4
  assert.equal(p.pricePerBooster, 10);   // 50 / 5
  assert.equal(p.svPerBooster, 20);      // 200 / 10
});

test('deriveProducts uses the latest non-null price and set value', () => {
  const products = [{ name: 'Gappy', type: 'BOX', release: '2000-01-01' }];
  const hist = { Gappy: { price: [360, null, 720], setVal: [100, 1440, null] } };
  deriveProducts(products, hist);
  const p = products[0];
  assert.equal(p.price, 720);            // latest non-null price
  assert.equal(p.setVal, 1440);          // latest non-null set value
  assert.equal(p.pricePerBooster, 20);   // 720 / 36
  assert.equal(p.svPerBooster, 72);      // 1440 / 20
});

test('deriveProducts reports missing price and set value', () => {
  const products = [{ name: 'Empty', type: 'BOX', release: '2000-01-01' }];
  const errors = deriveProducts(products, { Empty: { price: [null], setVal: [null] } });
  assert.equal(errors.length, 2);
  assert.match(errors[0], /"Empty": no valid Price/);
  assert.match(errors[1], /"Empty": no valid Set Value/);
});

test('deriveProducts reports a product absent from historical data', () => {
  const products = [{ name: 'Ghost', type: 'ETB', release: '2000-01-01' }];
  const errors = deriveProducts(products, {});
  assert.equal(errors.length, 2); // no price and no set value
});

// ── promo card: subtracted from price for the pack economics only ──
test('appliedPromo normalises to a non-negative value strictly below price', () => {
  assert.equal(appliedPromo(10, 100), 10);   // valid
  assert.equal(appliedPromo(0, 100), 0);     // none
  assert.equal(appliedPromo(-5, 100), 0);    // negative → ignored
  assert.equal(appliedPromo('x', 100), 0);   // non-numeric → ignored
  assert.equal(appliedPromo(100, 100), 0);   // == price → ignored (would zero the boosters)
  assert.equal(appliedPromo(150, 100), 0);   // > price → ignored
  assert.equal(appliedPromo(10, null), 0);   // no price to clamp against → ignored
});

test('deriveProducts subtracts the LATEST per-snapshot promo from price for pack economics, not from p.price', () => {
  // ETB (9 packs): €135 price, €9 promo → €126 ex-promo → €14/booster. The promo
  // is a per-snapshot series now (it moves over time); the latest non-null wins —
  // here an older €5 then a current €9, so €9 applies.
  const products = [{ name: 'Promo ETB', type: 'ETB', release: '2000-01-01' }];
  deriveProducts(products, { 'Promo ETB': { price: [130, 135], setVal: [252, 252], promo: [5, 9] } });
  const p = products[0];
  assert.equal(p.price, 135);            // full latest price preserved (what you pay)
  assert.equal(p.promoValue, 9);         // normalised LATEST promo stored
  assert.equal(p.pricePerBooster, 14);   // (135 − 9) / 9
  assert.equal(p.svPerBooster, 18);      // 252 / 14  (vs 12 without the promo cut)
});

test('deriveProducts ignores a promo with no value and matches the pre-promo numbers', () => {
  const { products, hist } = box('No Promo', 360, 720);
  deriveProducts(products, hist);
  assert.equal(products[0].promoValue, 0);
  assert.equal(products[0].pricePerBooster, 10); // unchanged: 360 / 36
  assert.equal(products[0].svPerBooster, 72);
});

// ── linearFit: least-squares slope/intercept + R² ──────────────
test('linearFit needs at least two points', () => {
  assert.equal(linearFit([]), null);
  assert.equal(linearFit([{ x: 1, y: 1 }]), null);
});

test('linearFit is null when the ages do not vary (vertical fit)', () => {
  assert.equal(linearFit([{ x: 2, y: 10 }, { x: 2, y: 40 }]), null);
});

test('linearFit recovers a perfect line with R² = 1', () => {
  // y = 5 + 2x exactly
  const fit = linearFit([{ x: 0, y: 5 }, { x: 1, y: 7 }, { x: 2, y: 9 }]);
  assert.ok(Math.abs(fit.a - 5) < 1e-9);
  assert.ok(Math.abs(fit.b - 2) < 1e-9);
  assert.ok(Math.abs(fit.r2 - 1) < 1e-9);
});

test('linearFit treats a flat spread of y as a perfect (R² = 1) flat line', () => {
  const fit = linearFit([{ x: 0, y: 3 }, { x: 1, y: 3 }, { x: 2, y: 3 }]);
  assert.ok(Math.abs(fit.b) < 1e-9); // zero slope
  assert.equal(fit.r2, 1);
});

test('linearFit reports R² ≈ 0 for an uncorrelated cloud', () => {
  // Symmetric zig-zag: best-fit slope is 0, so the fit explains no variance.
  const fit = linearFit([{ x: 0, y: 0 }, { x: 1, y: 5 }, { x: 2, y: 5 }, { x: 3, y: 0 }]);
  assert.ok(Math.abs(fit.b) < 1e-9);
  assert.ok(fit.r2 < 1e-9);
});

// ── expectedSvPerBooster: read the fit at an age, floored at 0 ──
test('expectedSvPerBooster reads the fit line at an age', () => {
  const fit = { a: 100, b: -10, r2: 1 };
  assert.equal(expectedSvPerBooster(fit, 3), 70); // 100 − 10·3
});

test('expectedSvPerBooster floors a negative extrapolation at 0', () => {
  const fit = { a: 100, b: -10, r2: 1 };
  assert.equal(expectedSvPerBooster(fit, 20), 0); // 100 − 200 → 0
});

test('expectedSvPerBooster is null without a fit', () => {
  assert.equal(expectedSvPerBooster(null, 3), null);
});

// ── fairPrice: invert the fit to a euro price + signed gap ──────
test('fairPrice inverts the fit: setVal × boosters ÷ expected SV/Booster', () => {
  // Expected SV/Booster of 72 for a box worth 720 set value → fair €360.
  const fit = { a: 72, b: 0, r2: 1 };
  const fp = fairPrice({ age: 4, setVal: 720, boosters: 36, price: 360 }, fit);
  assert.equal(fp.expected, 72);
  assert.equal(fp.fair, 360);      // 720 × 36 ÷ 72
  assert.equal(fp.gapPct, 0);      // priced exactly at fair
});

test('fairPrice reports a negative gap when priced under fair (a deal)', () => {
  const fit = { a: 72, b: 0, r2: 1 };
  const fp = fairPrice({ age: 4, setVal: 720, boosters: 36, price: 288 }, fit);
  assert.equal(fp.fair, 360);
  assert.equal(fp.gapPct, -20); // (288 − 360) / 360 → 20% under fair
});

test('fairPrice reports a positive gap when priced over fair', () => {
  const fit = { a: 72, b: 0, r2: 1 };
  const fp = fairPrice({ age: 4, setVal: 720, boosters: 36, price: 450 }, fit);
  assert.equal(fp.gapPct, 25); // (450 − 360) / 360 → 25% over fair
});

test('fairPrice adds the promo back so it stays comparable to the full price', () => {
  // Expected SV/Booster 72, setVal 720, 36 boosters → fair booster price €360.
  // With a €40 promo the fair *full* price is €400, and a product priced at €400
  // (whose €360 ex-promo boosters sit exactly on the line) reads gap 0.
  const fit = { a: 72, b: 0, r2: 1 };
  const fp = fairPrice({ age: 4, setVal: 720, boosters: 36, price: 400, promoValue: 40 }, fit);
  assert.equal(fp.fair, 400);   // 720 × 36 ÷ 72 + 40
  assert.equal(fp.gapPct, 0);   // (400 − 400) / 400
});

test('fairPrice is null when the expected value is non-positive', () => {
  const fit = { a: 0, b: -1, r2: 1 }; // expected floored to 0 at any positive age
  assert.equal(fairPrice({ age: 4, setVal: 720, boosters: 36, price: 360 }, fit), null);
});

test('fairPrice is null without a fit or when inputs are missing', () => {
  assert.equal(fairPrice({ age: 4, setVal: 720, boosters: 36, price: 360 }, null), null);
  const fit = { a: 72, b: 0, r2: 1 };
  assert.equal(fairPrice({ age: 4, setVal: null, boosters: 36, price: 360 }, fit), null);
  assert.equal(fairPrice({ age: 4, setVal: 720, boosters: null, price: 360 }, fit), null);
});

// ── Old-set suppression: don't invert a fit that's decayed near zero ──
test('fairPriceMaxAge is the fit age where expected drops below the fraction floor', () => {
  // a=100, b=-10, floor = 0.25·100 = 25, so expected hits 25 at age (100−25)/10 = 7.5.
  assert.equal(fairPriceMaxAge({ a: 100, b: -10, r2: 1 }), 7.5);
  assert.equal(FAIR_PRICE_MIN_EXPECTED_FRAC, 0.25);
});

test('fairPriceMaxAge is null without a fit, a flat/rising fit, or a non-positive intercept', () => {
  assert.equal(fairPriceMaxAge(null), null);
  assert.equal(fairPriceMaxAge({ a: 100, b: 0, r2: 1 }), null);   // never declines
  assert.equal(fairPriceMaxAge({ a: 100, b: 5, r2: 1 }), null);   // rises with age
  assert.equal(fairPriceMaxAge({ a: -5, b: -10, r2: 1 }), null);  // degenerate intercept
});

test('fairPrice suppresses old sets past the moving age limit, keeps younger ones', () => {
  const fit = { a: 100, b: -10, r2: 1 }; // limit at age 7.5 (expected 25)
  // Age 8 → expected 20 < 25 → suppressed (don't guess a vintage box's fair price).
  assert.equal(fairPrice({ age: 8, setVal: 720, boosters: 36, price: 4000 }, fit), null);
  // Age 7 → expected 30 ≥ 25 → a fair price is still stamped.
  const fp = fairPrice({ age: 7, setVal: 720, boosters: 36, price: 800 }, fit);
  assert.ok(fp && fp.fair > 0);
  assert.equal(fp.expected, 30);
});

test('FAIR_PRICE_MIN_R2 is a sensible 0–1 confidence threshold', () => {
  assert.ok(FAIR_PRICE_MIN_R2 > 0 && FAIR_PRICE_MIN_R2 < 1);
});

// ── verdict: synthesise fair gap + drawdown + set-value trend ───
test('verdict flags a clear deal as under fair price', () => {
  const v = verdict({ fairGap: -20, drawdown: -5, svTrend: 0, fairTrusted: true });
  assert.equal(v.label, 'Under fair price');
  assert.equal(v.tone, 'good');
  assert.equal(v.rank, 0);
});

test('verdict appends "near tracked low" to a deal deep off its peak', () => {
  const v = verdict({ fairGap: -20, drawdown: -30, svTrend: 0, fairTrusted: true });
  assert.equal(v.label, 'Under fair price · near tracked low');
  assert.equal(v.tone, 'good');
});

test('verdict calls a fairly-priced product no edge', () => {
  const v = verdict({ fairGap: 0, drawdown: -2, svTrend: 1, fairTrusted: true });
  assert.equal(v.label, 'Fair — no edge');
  assert.equal(v.tone, 'neutral');
  assert.equal(v.rank, 2);
});

test('verdict flags an expensive product, and notes an eroding set value', () => {
  const plain = verdict({ fairGap: 6, drawdown: -1, svTrend: 0, fairTrusted: true });
  assert.equal(plain.label, 'Over fair price');
  assert.equal(plain.tone, 'bad');
  const eroding = verdict({ fairGap: 15, drawdown: -1, svTrend: -12, fairTrusted: true });
  assert.equal(eroding.label, 'Overpriced for age · set value falling');
  assert.equal(eroding.tone, 'bad');
  assert.equal(eroding.rank, 4);
});

test('verdict ranks best deal → worst monotonically', () => {
  const ranks = [-20, -5, 0, 6, 15].map(g =>
    verdict({ fairGap: g, drawdown: 0, svTrend: 0, fairTrusted: true }).rank);
  for (let i = 1; i < ranks.length; i++) assert.ok(ranks[i] > ranks[i - 1]);
});

test('verdict stays neutral and drops the fair claim when the fit is weak', () => {
  const nearLow = verdict({ fairGap: -20, drawdown: -30, svTrend: 0, fairTrusted: false });
  assert.equal(nearLow.label, 'Near tracked low');
  assert.equal(nearLow.tone, 'neutral');
  const flat = verdict({ fairGap: -20, drawdown: -1, svTrend: 0, fairTrusted: false });
  assert.equal(flat.label, 'No clear edge');
  assert.equal(flat.tone, 'neutral');
});

test('verdict falls back to momentum when there is no fair gap', () => {
  const v = verdict({ fairGap: null, drawdown: -2, svTrend: -20, fairTrusted: true });
  assert.equal(v.label, 'Set value slipping');
  assert.equal(v.tone, 'neutral');
});

test('VERDICT thresholds are ordered under < 0 < over', () => {
  assert.ok(VERDICT.UNDER_STRONG < VERDICT.UNDER_SOFT);
  assert.ok(VERDICT.UNDER_SOFT < 0 && 0 < VERDICT.OVER_SOFT);
  assert.ok(VERDICT.OVER_SOFT < VERDICT.OVER_STRONG);
});

// ── setLabel: name a set from its members' common prefix ────────
test('setLabel strips the product-type suffix from a common prefix', () => {
  assert.equal(setLabel(['Surging Sparks Booster Box', 'Surging Sparks Elite Trainer Box']), 'Surging Sparks');
  assert.equal(setLabel(['Prismatic Evolutions Booster Bundle']), 'Prismatic Evolutions');
});

test('setLabel falls back to the first name when members share too little', () => {
  assert.equal(setLabel(['Ab', 'Xy']), 'Ab');
  assert.equal(setLabel([]), 'New release');
});

// ── groupSets: group products by release, newest first ──────────
test('groupSets groups by release date and names each set', () => {
  const products = [
    { name: 'Surging Sparks Booster Box', type: 'BOX', release: '2024-11-08' },
    { name: 'Surging Sparks Elite Trainer Box', type: 'ETB', release: '2024-11-08' },
    { name: 'Prismatic Evolutions Booster Box', type: 'BOX', release: '2025-01-17' },
  ];
  const sets = groupSets(products);
  assert.equal(sets.length, 2);
  // newest release first
  assert.equal(sets[0].label, 'Prismatic Evolutions');
  assert.equal(sets[1].label, 'Surging Sparks');
  assert.deepEqual(sets[1].members, ['Surging Sparks Booster Box', 'Surging Sparks Elite Trainer Box']);
});

test('groupSets over a type-filtered pool rolls a set up from members in scope', () => {
  // Passing only ETBs mimics the global "ETB only" filter: the BOX-only set drops out.
  const etbsOnly = [
    { name: 'Surging Sparks Elite Trainer Box', type: 'ETB', release: '2024-11-08' },
  ];
  const sets = groupSets(etbsOnly);
  assert.equal(sets.length, 1);
  assert.deepEqual(sets[0].members, ['Surging Sparks Elite Trainer Box']);
});

// ── groupEras: group products by era, newest era first ─────────
test('groupEras groups products by their era, newest era first', () => {
  const products = [
    { name: 'Surging Sparks Booster Box', type: 'BOX', release: '2024-11-08' },   // Scarlet & Violet
    { name: 'Prismatic Evolutions Booster Box', type: 'BOX', release: '2025-01-17' }, // Scarlet & Violet
    { name: 'Sword & Shield Booster Box', type: 'BOX', release: '2020-02-07' },    // Sword & Shield
  ];
  const eras = groupEras(products);
  assert.equal(eras.length, 2);
  assert.equal(eras[0].label, 'Scarlet & Violet');   // ERAS order = newest first
  assert.equal(eras[0].key, 'SV');
  assert.deepEqual(eras[0].members, ['Surging Sparks Booster Box', 'Prismatic Evolutions Booster Box']);
  assert.equal(eras[1].label, 'Sword & Shield');
});

test('groupEras drops eras with no member in the (type-filtered) pool', () => {
  const svOnly = [{ name: 'Surging Sparks ETB', type: 'ETB', release: '2024-11-08' }];
  const eras = groupEras(svOnly);
  assert.equal(eras.length, 1);
  assert.equal(eras[0].key, 'SV');
});

// ── meanSeries: snapshot-aligned mean with gap preservation ─────
test('meanSeries averages non-null values per index', () => {
  assert.deepEqual(meanSeries([[10, 20, 30], [20, 40, 60]]), [15, 30, 45]);
});

test('meanSeries ignores nulls but keeps a genuine all-null gap', () => {
  // index 1: only the second series has a value → that value; index 2: both null → null
  assert.deepEqual(meanSeries([[10, null, null], [30, 50, null]]), [20, 50, null]);
});

test('meanSeries handles a single input and empty input', () => {
  assert.deepEqual(meanSeries([[4, 8]]), [4, 8]);
  assert.deepEqual(meanSeries([]), []);
});

// ── concentrationShares: portfolio spread per bucket ────────────
test('concentrationShares aggregates by bucket and computes value shares', () => {
  const rows = [
    { bucket: 'A', value: 60, cost: 50 },
    { bucket: 'A', value: 20, cost: 10 },
    { bucket: 'B', value: 20, cost: 20 },
  ];
  const { totalValue, totalCost, buckets } = concentrationShares(rows);
  assert.equal(totalValue, 100);
  assert.equal(totalCost, 80);
  assert.equal(buckets[0].bucket, 'A');      // sorted by value desc
  assert.equal(buckets[0].value, 80);
  assert.equal(buckets[0].valueShare, 0.8);
  assert.equal(buckets[0].over, true);       // 0.8 ≥ 0.4
  assert.equal(buckets[1].bucket, 'B');
  assert.equal(buckets[1].valueShare, 0.2);
  assert.equal(buckets[1].over, false);
});

test('concentrationShares never divides by zero on an empty/zero portfolio', () => {
  const empty = concentrationShares([]);
  assert.equal(empty.totalValue, 0);
  assert.deepEqual(empty.buckets, []);
  const zero = concentrationShares([{ bucket: 'X', value: 0, cost: 0 }]);
  assert.equal(zero.buckets[0].valueShare, 0);
  assert.equal(zero.buckets[0].over, false);
});

test('OVER_EXPOSED_SHARE is the 40% concentration threshold', () => {
  assert.equal(OVER_EXPOSED_SHARE, 0.4);
  const { buckets } = concentrationShares([
    { bucket: 'A', value: 40, cost: 40 },
    { bucket: 'B', value: 60, cost: 60 },
  ]);
  assert.equal(buckets.find(b => b.bucket === 'A').over, true);  // exactly 0.4 → over
});

// ── rebalanceSuggestions: fair-price-aware diversifiers ─────────
test('rebalanceSuggestions ranks under-fair-price diversifiers, unheld sets first', () => {
  const products = [
    { name: 'Held deal',  type: 'BOX', setKey: 's1', fairGap: -20, fairTrusted: true },
    { name: 'New deal',   type: 'ETB', setKey: 's2', fairGap: -10, fairTrusted: true },
    { name: 'Over set',   type: 'BOX', setKey: 's3', fairGap: -30, fairTrusted: true },
    { name: 'Not a deal', type: 'ETB', setKey: 's4', fairGap:   5, fairTrusted: true },
    { name: 'Weak fit',   type: 'ETB', setKey: 's5', fairGap: -40, fairTrusted: false },
  ];
  const out = rebalanceSuggestions(products, {
    overSets: new Set(['s3']), overTypes: new Set(), heldSets: new Set(['s1']),
  });
  // unheld 'New deal' outranks held 'Held deal'; over-exposed set, non-deal and
  // weak-fit products are all excluded.
  assert.deepEqual(out.map(o => o.name), ['New deal', 'Held deal']);
  assert.equal(out[0].newSet, true);
  assert.equal(out[1].newSet, false);
});

test('rebalanceSuggestions excludes over-exposed types and honours the limit', () => {
  const products = [
    { name: 'A', type: 'BOX', setKey: 'a', fairGap: -10, fairTrusted: true },
    { name: 'B', type: 'ETB', setKey: 'b', fairGap: -20, fairTrusted: true },
    { name: 'C', type: 'BOX', setKey: 'c', fairGap: -30, fairTrusted: true },
  ];
  const excl = rebalanceSuggestions(products, { overTypes: new Set(['ETB']) });
  assert.deepEqual(excl.map(o => o.name).sort(), ['A', 'C']); // ETB 'B' gone
  const limited = rebalanceSuggestions(products, { limit: 1 });
  assert.equal(limited.length, 1);
});

// ── portfolioValueSeries: total holdings value across snapshots ──
test('portfolioValueSeries sums qty×price per snapshot, carry-filling gaps', () => {
  const holdings = { A: { quantity: 2 }, B: { quantity: 1 } };
  const hist = {
    A: { price: [10, null, 20], setVal: [] },
    B: { price: [null, 5, 6],  setVal: [] },
  };
  // A carry-fills to [10,10,20]; B back-fills the leading gap to [5,5,6].
  // i0: 2·10 + 1·5 = 25; i1: 2·10 + 1·5 = 25; i2: 2·20 + 1·6 = 46
  assert.deepEqual(portfolioValueSeries(holdings, hist, 3), [25, 25, 46]);
});

test('portfolioValueSeries returns [] when nothing is valuable', () => {
  assert.deepEqual(portfolioValueSeries({}, {}, 3), []);
  assert.deepEqual(portfolioValueSeries({ A: { quantity: 0 } }, { A: { price: [1] } }, 1), []);
  assert.deepEqual(portfolioValueSeries({ A: { quantity: 1 } }, { A: { price: [null] } }, 1), []);
});

// ── portfolioValueChange: trailing 7d/30d change of the basket value ──
test('portfolioValueChange measures the basket value change by calendar date', () => {
  // 31 daily snapshots; one holding of qty 2 whose price runs 100 → 130.
  const dates = [], price = [];
  for (let i = 0; i <= 30; i++) {
    dates.push(`2026-03-${String(i + 1).padStart(2, '0')}`);
    price.push(100 + i);
  }
  const holdings = { A: { quantity: 2 } };
  const hist = { A: { price, setVal: [] } };
  const c = portfolioValueChange(holdings, hist, dates);
  // Value tracks price (qty is a constant factor), so % change == price % change:
  // 30d: 130 vs 100 = +30%; 7d: 130 vs 123 (2026-03-24).
  assert.equal(c.change30d, 30);
  assert.ok(Math.abs(c.change7d - ((130 - 123) / 123) * 100) < 1e-9);
  assert.ok(Math.abs(c.change1d - ((130 - 129) / 129) * 100) < 1e-9); // 1d: 130 vs 129
});

test('portfolioValueChange is null with no holdings, no dates, or an uncovered window', () => {
  const dates = ['2026-03-01', '2026-03-08'];
  assert.deepEqual(portfolioValueChange({}, {}, dates), { change1d: null, change7d: null, change30d: null });
  assert.deepEqual(portfolioValueChange({ A: { quantity: 1 } }, { A: { price: [1, 2] } }, null),
    { change1d: null, change7d: null, change30d: null });
  // 7 days of history covers 7d but not 30d.
  const c = portfolioValueChange({ A: { quantity: 1 } }, { A: { price: [1, 2] } }, dates);
  assert.ok(c.change7d != null);
  assert.equal(c.change30d, null);
});

// ── momentum: 7d / 30d windows / since-first / SV trend / drawdown ──
// Two of these (drawdown, svSinceFirst) are Board-verdict ingredients, so this
// math being right is part of the verdict being right.
test('momentum computes since-first, SV trend and drawdown', () => {
  const m = momentum({ price: [100, 120, 90], setVal: [200, 210, 220] });
  assert.equal(m.price, 90);
  assert.equal(m.sinceFirst, -10);                 // 100 → 90
  assert.equal(m.svSinceFirst, 10);                // 200 → 220
  assert.equal(m.drawdown, -25);                   // peak 120 → 90
});

test('momentum ignores null gaps — only tracked values count', () => {
  const m = momentum({ price: [null, 100, null, 110], setVal: [null, 50, null, null] });
  assert.equal(m.sinceFirst, 10);
  assert.equal(m.svSinceFirst, null);              // only one tracked set value
  assert.equal(m.drawdown, 0);                     // at the tracked peak
});

test('momentum is null without at least two tracked prices', () => {
  assert.equal(momentum(null), null);
  assert.equal(momentum({ price: [100], setVal: [1, 2] }), null);
  assert.equal(momentum({ price: [null, null], setVal: [] }), null);
});

test('momentum drawdown is 0 at the peak and negative below it', () => {
  assert.equal(momentum({ price: [80, 100], setVal: [] }).drawdown, 0);
  assert.equal(momentum({ price: [100, 75], setVal: [] }).drawdown, -25);
});

// ── the 7d / 30d windows are measured by calendar date, not snapshot index ──
test('momentum 7d/30d change use date-based look-back over daily snapshots', () => {
  // 31 daily snapshots; price 100 → 131 (+1/day). Latest is day 30.
  const dates = [], price = [];
  for (let i = 0; i <= 30; i++) {
    dates.push(`2026-03-${String(i + 1).padStart(2, '0')}`);   // 2026-03-01 … 2026-03-31
    price.push(100 + i);
  }
  const m = momentum({ price, setVal: [] }, dates);
  // 1 day before 2026-03-31 is 2026-03-30 (price 129); 130 vs 129.
  assert.ok(Math.abs(m.change1d - ((130 - 129) / 129) * 100) < 1e-9);
  // 7 days before 2026-03-31 is 2026-03-24 (price 123); 130 vs 123.
  assert.ok(Math.abs(m.change7d - ((130 - 123) / 123) * 100) < 1e-9);
  // 30 days before is 2026-03-01 (price 100); 130 vs 100 = +30%.
  assert.equal(m.change30d, 30);
});

test('momentum windows are null without dates, and blank until covered', () => {
  const bare = momentum({ price: [100, 130], setVal: [] });     // no dates passed
  assert.equal(bare.change7d, null);
  assert.equal(bare.change30d, null);
  // A short daily history covers 7d but not yet 30d.
  const dates = [], price = [];
  for (let i = 0; i <= 9; i++) { dates.push(`2026-03-${String(i + 1).padStart(2, '0')}`); price.push(100 + i); }
  const m = momentum({ price, setVal: [] }, dates);
  assert.ok(m.change7d != null);
  assert.equal(m.change30d, null);                 // window predates all history
});

test('momentum will not report a short window that actually spans a long gap', () => {
  // Monthly-only history: a "7d change" has no baseline within a week, so it is
  // null rather than a mislabelled month-long change — but 30d is legit.
  const dates = ['2026-01-31', '2026-02-28', '2026-03-31'];
  const price = [100, 110, 120];
  const m = momentum({ price, setVal: [] }, dates);
  assert.equal(m.change7d, null);                  // nearest baseline is ~31 days back
  // 30 days before 2026-03-31 is 2026-03-01; nearest snapshot on/before is
  // 2026-02-28 (price 110), within the 30-day grace → 120 vs 110.
  assert.ok(Math.abs(m.change30d - ((120 - 110) / 110) * 100) < 1e-9);
});

// ── movingAverageSeries: the 30-day price smoother (drill-down overlay) ──
// Calendar-windowed, emitted only where a real ~month of daily points sits behind
// a snapshot — so it degrades gracefully on the mixed monthly/daily cadence.
test('movingAverageSeries: full daily window returns the trailing mean', () => {
  // 40 daily snapshots, price 100 → 139 (+1/day). At the latest point the trailing
  // 30-day window covers days 10..39 (prices 110..139), mean = 124.5.
  const dates = [], price = [];
  const base = Date.UTC(2026, 6, 1);
  for (let i = 0; i < 40; i++) {
    dates.push(new Date(base + i * 86400000).toISOString().slice(0, 10));
    price.push(100 + i);
  }
  const ma = movingAverageSeries(price, dates);
  assert.ok(ma.length > 0);
  const last = ma[ma.length - 1];
  assert.equal(last.x, Date.parse(dates[39]));
  // Trailing window is [end−30d, end] inclusive → days 9..39 (prices 109..139), mean 124.
  assert.equal(last.y, 124);
});

test('movingAverageSeries: sparse monthly history is suppressed (no fake-smooth line)', () => {
  // One point per month: a 30-day trailing window never holds minPoints samples.
  const dates = ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31'];
  const price = [100, 110, 120, 130, 140];
  assert.deepEqual(movingAverageSeries(price, dates), []);
});

test('movingAverageSeries: partial early daily history is not yet plotted', () => {
  // Only 12 daily points exist; the earliest snapshots have < half a window of
  // history behind them, so a point is emitted only once the window is deep enough.
  const dates = [], price = [];
  const base = Date.UTC(2026, 6, 26);
  for (let i = 0; i < 12; i++) {
    dates.push(new Date(base + i * 86400000).toISOString().slice(0, 10));
    price.push(500 + i);
  }
  const ma = movingAverageSeries(price, dates);
  // Fewer emitted points than snapshots: the oldest ones lack a ≥15-day span behind them.
  assert.ok(ma.length < price.length);
  // Every emitted mean sits within the observed price range (a mean can't exceed its inputs).
  for (const pt of ma) { assert.ok(pt.y >= 500 && pt.y <= 511); }
});

test('movingAverageSeries: nulls are skipped and a gap does not fabricate a window', () => {
  // A daily run, a long null gap, then a fresh short daily run. The window after the
  // gap must count only the real samples in it, never bridge the gap.
  const dates = [], price = [];
  const base = Date.UTC(2026, 6, 1);
  for (let i = 0; i < 40; i++) {
    dates.push(new Date(base + i * 86400000).toISOString().slice(0, 10));
    price.push(i < 35 ? 200 : null);                 // last 5 days untracked
  }
  const ma = movingAverageSeries(price, dates);
  // All tracked prices are 200, so every emitted mean is exactly 200 (never diluted by nulls).
  for (const pt of ma) assert.equal(pt.y, 200);
});

test('movingAverageSeries: guards bad input', () => {
  assert.deepEqual(movingAverageSeries(null, []), []);
  assert.deepEqual(movingAverageSeries([1, 2], ['2026-01-01']), []);   // length mismatch
  assert.deepEqual(movingAverageSeries([100, 110], ['2026-01-01', '2026-01-02']), []); // < minPoints
});

// ── dataMaturity: the raw "how settled is this?" facts ───────────
// Surfaced in the drill-down so a buyer can judge a young product's risk; it must
// never feed the verdict or the fair price, so its job is only to report facts.
test('dataMaturity reports snapshot depth, span, and peak-to-trough swings', () => {
  const dm = dataMaturity(
    { price: [100, 150, 120], setVal: [1000, 900, 800] },
    ['2026-01-01', '2026-02-01', '2026-03-01'],
  );
  assert.equal(dm.snapshots, 3);
  assert.equal(dm.spanDays, 59);                     // Jan 1 → Mar 1
  assert.equal(dm.priceSwingPct, 40.5);              // (150−100)/123.33 mean
  assert.equal(dm.svSwingPct, 22.2);                 // (1000−800)/900 mean
});

test('dataMaturity swing is peak-to-trough, not net — a round trip still swings', () => {
  // Price ran up and came back: net change ~0, but the instability is real.
  const dm = dataMaturity({ price: [100, 200, 100], setVal: [] }, null);
  assert.equal(dm.priceSwingPct, 75);                // (200−100)/133.33 mean
  assert.equal(dm.svSwingPct, null);                 // no tracked set values
  assert.equal(dm.spanDays, null);                   // no dates supplied
});

test('dataMaturity counts only tracked snapshots and needs two for a span/swing', () => {
  const dm = dataMaturity(
    { price: [null, 100, null], setVal: [null, 500, null] },
    ['2026-01-01', '2026-02-01', '2026-03-01'],
  );
  assert.equal(dm.snapshots, 1);
  assert.equal(dm.spanDays, null);                   // <2 tracked → no span
  assert.equal(dm.priceSwingPct, null);              // <2 tracked → no swing
});

test('dataMaturity is null when nothing is tracked', () => {
  assert.equal(dataMaturity(null, []), null);
  assert.equal(dataMaturity({ price: [null, null], setVal: [] }, []), null);
});

// ── eras: release date → named TCG era (grouped board) ───────────
test('eraForRelease maps a release date to its era by boundary', () => {
  assert.equal(eraForRelease('2014-02-05').key, 'XY');    // first XY set
  assert.equal(eraForRelease('2016-11-02').key, 'XY');    // Evolutions, still XY
  assert.equal(eraForRelease('2017-02-03').key, 'SM');    // Sun & Moon base
  assert.equal(eraForRelease('2019-11-01').key, 'SM');    // Cosmic Eclipse
  assert.equal(eraForRelease('2020-02-07').key, 'SWSH');  // Sword & Shield
  assert.equal(eraForRelease('2023-03-31').key, 'SV');    // Scarlet & Violet
  assert.equal(eraForRelease('2025-09-26').key, 'ME');    // Mega Evolutions
  assert.equal(eraForRelease('2026-05-22').key, 'ME');    // later ME set
});

test('eraForRelease boundaries are half-open [from, next) — the day itself is the new era', () => {
  assert.equal(eraForRelease('2025-09-25').key, 'SV');    // day before ME → still SV
  assert.equal(eraForRelease('2025-09-26').key, 'ME');    // ME starts on its date
  assert.equal(eraForRelease(null), null);
  assert.equal(eraForRelease('2013-01-01').key, 'XY');    // pre-XY falls back to oldest
});

// ── groupStats: the era/set headline aggregates ──────────────────
test('groupStats aggregates count, mean SV/Booster, fair gap, under-fair and price range', () => {
  const g = groupStats([
    { svPerBooster: 100, fairGap: -20, price: 200 },
    { svPerBooster: 200, fairGap:  10, price: 400 },
    { svPerBooster: 150, fairGap: null, price: 300 }, // no fair gap → excluded from mean
  ]);
  assert.equal(g.count, 3);
  assert.equal(g.meanSvb, 150);        // (100+200+150)/3
  assert.equal(g.meanFairGap, -5);     // (-20+10)/2, gap-less product ignored
  assert.equal(g.underFair, 1);        // only the -20
  assert.equal(g.minPrice, 200);
  assert.equal(g.maxPrice, 400);
});

test('groupStats is null-safe on an empty or metric-less group', () => {
  const g = groupStats([]);
  assert.equal(g.count, 0);
  assert.equal(g.meanSvb, null);
  assert.equal(g.meanFairGap, null);
  assert.equal(g.underFair, 0);
  assert.equal(g.minPrice, null);
});

// ── trendDirection: the board's ▲/▼ arrow ────────────────────────
test('trendDirection reports the sign of the latest tracked move', () => {
  assert.equal(trendDirection([100, 110]), 1);
  assert.equal(trendDirection([110, 100]), -1);
  assert.equal(trendDirection([100, 100]), 0);
  assert.equal(trendDirection([100, 110, null]), 1); // trailing gap ignored
});

test('trendDirection is 0 with fewer than two tracked prices', () => {
  assert.equal(trendDirection([]), 0);
  assert.equal(trendDirection([100]), 0);
  assert.equal(trendDirection([null, 100, null]), 0);
});

// ── buySignal: price dropped, set value held ─────────────────────
test('buySignal fires when price drops ≥5% while set value holds', () => {
  assert.equal(buySignal({ price: [100, 90], setVal: [500, 500] }), true);   // −10% / 0%
  assert.equal(buySignal({ price: [100, 95], setVal: [500, 480] }), true);   // −5% / −4%
});

test('buySignal stays quiet on a small dip or an eroding set value', () => {
  assert.equal(buySignal({ price: [100, 97], setVal: [500, 500] }), false);  // −3%: not a real drop
  assert.equal(buySignal({ price: [100, 90], setVal: [500, 450] }), false);  // SV fell 10% too
  assert.equal(buySignal({ price: [100, 110], setVal: [500, 500] }), false); // price rose
});

test('buySignal needs two tracked points on both series', () => {
  assert.equal(buySignal(null), false);
  assert.equal(buySignal({ price: [100, 90], setVal: [500] }), false);
  assert.equal(buySignal({ price: [90], setVal: [500, 500] }), false);
});

test('BUY_SIGNAL thresholds are the documented −5% / −5%', () => {
  assert.equal(BUY_SIGNAL_PRICE_DROP, -5);
  assert.equal(BUY_SIGNAL_SV_HOLD, -5);
});

// ── sellSignal: price ran up, set value didn't follow (the buy mirror) ──
test('sellSignal fires when price rises ≥5% while set value stalls', () => {
  assert.equal(sellSignal({ price: [100, 110], setVal: [500, 500] }), true);   // +10% / 0%
  assert.equal(sellSignal({ price: [100, 105], setVal: [500, 520] }), true);   // +5% / +4% (value lagged)
});

test('sellSignal stays quiet on a small rise or a value-backed move', () => {
  assert.equal(sellSignal({ price: [100, 103], setVal: [500, 500] }), false);  // +3%: not a real run-up
  assert.equal(sellSignal({ price: [100, 110], setVal: [500, 560] }), false);  // SV rose 12% too (backed)
  assert.equal(sellSignal({ price: [100, 90], setVal: [500, 500] }), false);   // price fell (a buy case)
});

test('sellSignal needs two tracked points on both series', () => {
  assert.equal(sellSignal(null), false);
  assert.equal(sellSignal({ price: [100, 110], setVal: [500] }), false);
  assert.equal(sellSignal({ price: [110], setVal: [500, 500] }), false);
});

// ── sellStrength: the exit-side ranking metric ──
test('sellStrength blends over-fair and un-backed run-up when the fit is trusted', () => {
  // 20% over fair + a +12% 30d run-up (flagged) → 20 + 0.5×12 = 26.
  const p = { fairGap: 20, change30d: 12, runUp: true };
  assert.equal(sellStrength(p, true), 20 + SELL.RUNUP_WEIGHT * 12);
});

test('sellStrength counts over-fair alone (no run-up needed)', () => {
  const p = { fairGap: 15, change30d: 2, runUp: false };
  assert.equal(sellStrength(p, true), 15);   // run-up term 0 (not flagged)
});

test('sellStrength ignores the fair term when the fit is not trusted (run-up only)', () => {
  const p = { fairGap: 40, change30d: 10, runUp: true };
  assert.equal(sellStrength(p, false), SELL.RUNUP_WEIGHT * 10);   // fair claim dropped
});

test('sellStrength is 0 for a fairly-priced, quiet product', () => {
  assert.equal(sellStrength({ fairGap: -5, change30d: -2, runUp: false }, true), 0);
  assert.equal(sellStrength({ fairGap: 1, change30d: null, runUp: false }, true), 0); // under OVER_FAIR_MIN
  assert.equal(sellStrength(null, true), 0);
});

test('sellStrength requires a positive 30d move for the run-up term', () => {
  // Flagged run-up but the 30d window shows a net fall → no run-up contribution.
  assert.equal(sellStrength({ fairGap: -3, change30d: -8, runUp: true }, true), 0);
});

test('SELL_SIGNAL thresholds are the documented +5% / +5% mirror of the buy side', () => {
  assert.equal(SELL_SIGNAL_PRICE_RISE, 5);
  assert.equal(SELL_SIGNAL_SV_STALL, 5);
});

// ── verdict: the optional run-up (sell caution) folds in without a fair claim ──
test('verdict adds "un-backed run-up" to an overpriced product when set value is not already falling', () => {
  const v = verdict({ fairGap: 15, drawdown: -1, svTrend: 0, fairTrusted: true, runUp: true });
  assert.equal(v.label, 'Overpriced for age · un-backed run-up');
  assert.equal(v.tone, 'bad');
  // A falling set value still wins the single clause slot (it's the stronger cue).
  const eroding = verdict({ fairGap: 15, drawdown: -1, svTrend: -12, fairTrusted: true, runUp: true });
  assert.equal(eroding.label, 'Overpriced for age · set value falling');
});

test('verdict surfaces a run-up as a neutral note when there is no fair anchor', () => {
  const v = verdict({ fairGap: null, drawdown: -1, svTrend: 0, fairTrusted: true, runUp: true });
  assert.equal(v.label, 'Un-backed run-up');
  assert.equal(v.tone, 'neutral');            // no fair claim without a trusted fit
});

test('verdict without runUp is unchanged (default false)', () => {
  const a = verdict({ fairGap: 15, drawdown: -1, svTrend: 0, fairTrusted: true });
  const b = verdict({ fairGap: 15, drawdown: -1, svTrend: 0, fairTrusted: true, runUp: false });
  assert.deepEqual(a, b);
  assert.equal(a.label, 'Overpriced for age');
});

// ── peerResiduals: actual SV/Booster vs the age-fit expectation ──
test('peerResiduals ranks by residual, best first', () => {
  // Fit line: expected = 10 + 2·age
  const fit = { a: 10, b: 2, r2: 1 };
  const rows = peerResiduals([
    { name: 'A', type: 'BOX', age: 5, svPerBooster: 15 },  // expected 20 → −5
    { name: 'B', type: 'ETB', age: 1, svPerBooster: 20 },  // expected 12 → +8
  ], fit);
  assert.deepEqual(rows.map(r => r.name), ['B', 'A']);
  assert.equal(rows[0].expected, 12);
  assert.equal(rows[0].residual, 8);
  assert.equal(rows[1].residual, -5);
});

test('peerResiduals floors a negative extrapolated expectation at 0', () => {
  // Steeply falling fit: expected would be negative for an old product.
  const fit = { a: 10, b: -3, r2: 1 };
  const [row] = peerResiduals([{ name: 'Old', type: 'BOX', age: 6, svPerBooster: 4 }], fit);
  assert.equal(row.expected, 0);
  assert.equal(row.residual, 4);
});

test('peerResiduals without a fit defaults every expectation to the product itself', () => {
  const rows = peerResiduals([{ name: 'A', type: 'BOX', age: 2, svPerBooster: 50 }], null);
  assert.equal(rows[0].expected, 50);
  assert.equal(rows[0].residual, 0);
});

// ── scenarioOutcome: the §09 what-if recomputation ───────────────
test('scenarioOutcome applies the deriveProducts formulas to slider values', () => {
  const p = { type: 'BOX', boosters: 36, ageWeight: 0.5, svPerBooster: 100, price: 360, setVal: 1000 };
  // priceVal 720, svVal 1000: ppb = 20, svb = 50, score = 25
  const out = scenarioOutcome(p, 1000, 720);
  assert.equal(out.svPerBooster, 50);
  assert.equal(out.score, 25);
  assert.equal(out.svbDelta, -50);
});

test('scenarioOutcome falls back to the type constant when boosters is unset', () => {
  // The hardcoded fallback products carry no `boosters` field.
  const p = { type: 'ETB', ageWeight: 1, svPerBooster: 10, score: 10 };
  const out = scenarioOutcome(p, 90, 9);          // ppb = 1, svb = 90
  assert.equal(out.svPerBooster, 90);
});

test('scenarioOutcome buckets the score into the four signals', () => {
  const p = { type: 'BOX', boosters: 36, ageWeight: 1, svPerBooster: 0, score: 0 };
  const at = score => scenarioOutcome(p, score, 36).signal; // ppb=1 → svb=svVal=score
  assert.equal(at(SCENARIO_SIGNAL.STRONG_BUY), 'strong-buy');
  assert.equal(at(SCENARIO_SIGNAL.WATCH), 'watch');
  assert.equal(at(SCENARIO_SIGNAL.NEUTRAL), 'neutral');
  assert.equal(at(SCENARIO_SIGNAL.NEUTRAL - 1), 'avoid');
});

test('scenarioOutcome at price 0 has no signal and zero value density', () => {
  const p = { type: 'BOX', boosters: 36, ageWeight: 1, svPerBooster: 100, score: 100 };
  const out = scenarioOutcome(p, 1000, 0);
  assert.equal(out.signal, null);
  assert.equal(out.svPerBooster, 0);
  assert.equal(out.score, 0);
});

// ── fairAlertTarget: the % below fair alert threshold ────────────
test('fairAlertTarget is pct% below the fair price', () => {
  assert.equal(fairAlertTarget(100, 10), 90);
  assert.equal(fairAlertTarget(200, 0), 200);
});

test('fairAlertTarget is null when either input is missing', () => {
  assert.equal(fairAlertTarget(null, 10), null);
  assert.equal(fairAlertTarget(100, null), null);
});

// ── snapshotGaps: silently skipped months in the cadence ─────────
test('snapshotGaps flags consecutive dates further apart than the limit', () => {
  const gaps = snapshotGaps(['2026-01-15', '2026-02-14', '2026-04-20'], 45);
  assert.equal(gaps.length, 1);
  assert.deepEqual(gaps[0], { from: '2026-02-14', to: '2026-04-20', days: 65 });
});

test('snapshotGaps is empty when the monthly cadence held', () => {
  assert.deepEqual(snapshotGaps(['2026-01-18', '2026-02-23', '2026-03-20', '2026-04-20'], 45), []);
});

test('snapshotGaps sorts unordered input and ignores blanks', () => {
  const gaps = snapshotGaps(['2026-04-20', null, '2026-01-15', '2026-02-14'], 45);
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0].from, '2026-02-14');
});

test('snapshotGaps handles empty and single-date inputs', () => {
  assert.deepEqual(snapshotGaps([], 45), []);
  assert.deepEqual(snapshotGaps(['2026-01-01'], 45), []);
  assert.deepEqual(snapshotGaps(null, 45), []);
});

test('SNAPSHOT_GAP_DAYS allows a monthly cadence with slack', () => {
  assert.ok(SNAPSHOT_GAP_DAYS > 31 && SNAPSHOT_GAP_DAYS < 62);
});

// ── typeOutliers: same-set SV/Booster consistency ────────────────
// Products of one release share the same singles market, so a member whose
// SV/Booster is far off its siblings likely carries the wrong Type.
const setOf = (release, ...members) =>
  members.map(([name, type, svb]) => ({ name, type, release, svPerBooster: svb }));

test('typeOutliers flags a member far from its set siblings', () => {
  // An ETB mistyped as BOX reads 4× too low vs its two siblings.
  const products = setOf('2025-01-17',
    ['S ETB', 'ETB', 150], ['S Bundle', 'BUNDLE', 160], ['S Box', 'BOX', 38]);
  const out = typeOutliers(products, 2.5);
  assert.equal(out.length, 1);
  assert.equal(out[0].name, 'S Box');
  assert.equal(out[0].peerMedian, 155);
  assert.ok(out[0].factor < 1 / 2.5);
});

test('typeOutliers flags both sides of an inconsistent pair', () => {
  // With two members it cannot tell which is wrong — flag the pair.
  const out = typeOutliers(setOf('2025-01-17', ['A', 'ETB', 150], ['B', 'BOX', 37.5]), 2.5);
  assert.deepEqual(out.map(o => o.name).sort(), ['A', 'B']);
});

test('typeOutliers stays quiet on a consistent set and across sets', () => {
  // Within-set spread under the ratio; large *between*-set differences are fine.
  const products = [
    ...setOf('2025-01-17', ['P ETB', 'ETB', 132], ['P Bundle', 'BUNDLE', 185]),
    ...setOf('2019-02-01', ['Old Box', 'BOX', 32]),   // single-member set: no check
  ];
  assert.deepEqual(typeOutliers(products, 2.5), []);
});

test('typeOutliers ignores unscored members and sorts most extreme first', () => {
  const products = [
    ...setOf('2025-01-17', ['A', 'ETB', 100], ['B', 'BOX', 10], ['C', 'BUNDLE', 105]),
    ...setOf('2024-08-02', ['D', 'ETB', 100], ['E', 'BOX', 30], ['F', 'BUNDLE', 95]),
    { name: 'G', type: 'BOX', release: '2024-08-02', svPerBooster: null },
  ];
  const out = typeOutliers(products, 2.5);
  // B is 10× off its peers, E ~3.2× — B first.
  assert.deepEqual(out.map(o => o.name), ['B', 'E']);
});

test('typeOutliers does not flag the live catalogue pattern', () => {
  // Regression guard: the real multi-product sets (ETB vs Bundle in one
  // release) sit well inside the ratio and must never be flagged.
  const products = [
    ...setOf('2025-01-17', ['Prismatic ETB', 'ETB', 132.3], ['Prismatic Bundle', 'BUNDLE', 185.2]),
    ...setOf('2025-07-18', ['WF ETB', 'ETB', 168.5], ['WF Bundle', 'BUNDLE', 173.6],
                           ['BB ETB', 'ETB', 162.6], ['BB Bundle', 'BUNDLE', 158.4]),
    ...setOf('2026-01-30', ['AH ETB', 'ETB', 311.3], ['AH Bundle', 'BUNDLE', 337.2]),
  ];
  assert.deepEqual(typeOutliers(products, 2.5), []);
});

// ── fit confidence ──────────────────────────────────────────────────────────
// The board shows the band, not the statistic (F10): a bare R² reads as more
// authoritative than a weak fit deserves.

test('fitConfidence names the band and agrees with the trust gate', () => {
  assert.equal(fitConfidence(0.9).key, 'strong');
  assert.equal(fitConfidence(0.5).key, 'strong');      // inclusive lower bound
  assert.equal(fitConfidence(0.49).key, 'moderate');
  assert.equal(fitConfidence(0.25).key, 'moderate');   // == FAIR_PRICE_MIN_R2
  assert.equal(fitConfidence(0.2449).key, 'rough');
  assert.equal(fitConfidence(0).key, 'rough');

  // "trusted" must mean exactly what fairPriceTrusted() means in the page,
  // or the board could say "moderate fit" about a price the verdict ignores.
  assert.equal(fitConfidence(0.25).trusted, true);
  assert.equal(fitConfidence(0.2499).trusted, false);
  assert.equal(fitConfidence(0.9).trusted, true);
});

test('fitConfidence returns null without a usable fit', () => {
  assert.equal(fitConfidence(null), null);
  assert.equal(fitConfidence(undefined), null);
  assert.equal(fitConfidence(NaN), null);
});

test('FIT_BANDS is ordered high-to-low so the first match wins', () => {
  const mins = FIT_BANDS.map(b => b.min);
  assert.deepEqual(mins, [...mins].sort((a, b) => b - a));
  assert.ok(FIT_BANDS.every(b => b.label && b.key));
});

// ── realisedPnL: the closed side of the portfolio ──
test('realisedPnL sums proceeds, cost and realised gain across sales', () => {
  const r = realisedPnL([
    { quantity: 2, salePrice: 120, costBasis: 100 },  // +40
    { quantity: 1, salePrice: 80,  costBasis: 100 },  // −20
  ]);
  assert.equal(r.proceeds, 320);   // 240 + 80
  assert.equal(r.cost, 300);       // 200 + 100
  assert.equal(r.realised, 20);    // 320 − 300
  assert.equal(r.units, 3);
});

test('realisedPnL is zero for no sales and ignores malformed rows', () => {
  assert.deepEqual(realisedPnL([]), { realised: 0, proceeds: 0, cost: 0, units: 0 });
  assert.deepEqual(realisedPnL(null), { realised: 0, proceeds: 0, cost: 0, units: 0 });
  const r = realisedPnL([
    { quantity: 0, salePrice: 100, costBasis: 50 },   // zero qty → skipped
    { quantity: 2, salePrice: 'x', costBasis: 50 },   // NaN price → skipped
    { quantity: 1, salePrice: 60, costBasis: 40 },    // +20 (the only valid row)
  ]);
  assert.equal(r.realised, 20);
  assert.equal(r.units, 1);
});

// ── buildLedger: the unified buy/sell transaction history ──
test('buildLedger merges buys and sells newest-first with per-line P&L', () => {
  const purchases = [{ id: 'b1', name: 'A', quantity: 2, unitPrice: 100, boughtOn: '2026-01-10' }];
  const sales     = [{ id: 's1', name: 'A', quantity: 1, salePrice: 130, costBasis: 100, soldOn: '2026-03-01' }];
  const led = buildLedger(purchases, sales, { A: 120 });
  assert.equal(led.length, 2);
  // Newest first: the March sale precedes the January buy.
  assert.equal(led[0].id, 's1');
  assert.equal(led[0].kind, 'sell');
  assert.equal(led[0].pnl, 30);            // realised (130 − 100) × 1
  assert.equal(led[0].pnlKind, 'realised');
  assert.equal(led[1].kind, 'buy');
  assert.equal(led[1].pnl, 40);            // unrealised (120 − 100) × 2
  assert.equal(led[1].pnlKind, 'unrealised');
});

test('buildLedger leaves a buy P&L null when the latest price is unknown', () => {
  const led = buildLedger([{ id: 'b1', name: 'Z', quantity: 3, unitPrice: 50, boughtOn: '2026-02-02' }], [], {});
  assert.equal(led.length, 1);
  assert.equal(led[0].pnl, null);
  assert.equal(led[0].pnlKind, 'unrealised');
});

test('buildLedger handles empty/nullish inputs', () => {
  assert.deepEqual(buildLedger([], [], {}), []);
  assert.deepEqual(buildLedger(null, null, null), []);
});

// ── sealedIndex: the chain-linked, equal-weighted price index ──
// Consecutive ISO dates from a start date (default: the index base).
const daysFrom = (n, from = INDEX.BASE) => Array.from({ length: n }, (_, i) =>
  new Date(Date.parse(from) + i * 86400000).toISOString().slice(0, 10));
// Price rows → the index. Products are named A, B, C… in argument order.
function indexOf(rows, { dates = daysFrom(rows[0].length), type = 'BOX', ...opts } = {}) {
  const products = rows.map((_, i) => ({ name: String.fromCharCode(65 + i), type, release: '2024-01-26' }));
  const hist = Object.fromEntries(rows.map((price, i) => [products[i].name, { price }]));
  return sealedIndex(products, hist, dates, { minProducts: 1, ...opts });
}
function assertLevels(idx, expected, eps = 0.005) {
  assert.ok(idx, 'expected an index, got null');
  assert.equal(idx.values.length, expected.length);
  expected.forEach((e, i) => {
    if (e === null) assert.equal(idx.values[i], null, `date ${i}`);
    else assert.ok(Math.abs(idx.values[i] - e) < eps, `date ${i}: ${idx.values[i]} ≠ ${e}`);
  });
}

test('sealedIndex: the move is the geometric mean of the price relatives', () => {
  // √(110/100 × 90/100) = √0.99 = 0.994987 → 99.499 (an arithmetic mean says 100)
  const idx = indexOf([[100, 110], [100, 90]]);
  assertLevels(idx, [100, 99.499], 0.0005);
  assert.equal(idx.start, '2026-08-01');
  assert.equal(idx.asOf, '2026-08-02');
  assert.equal(idx.level, idx.values[1]);
  assert.equal(idx.count, 2);
  // 99.499/100 − 1 = −0.501%
  assert.ok(Math.abs(idx.change1d + 0.501) < 0.001);
  assert.equal(idx.change7d, null);
});

test('sealedIndex: a one-day price artefact never reaches the index', () => {
  assertLevels(indexOf([[100, 100, 9, 100], [50, 50, 50, 50]]), [100, 100, 100, 100], 1e-9);
});

test('sealedIndex: a confirmed jump counts in full, one date late', () => {
  // date 3 waits; date 4 agrees: √(200/100 × 1) = 1.41421 → 141.42
  assertLevels(indexOf([[100, 100, 200, 200], [50, 50, 50, 50]]), [100, 100, 100, 141.42]);
});

test('sealedIndex: consecutive wild prices wait until two in a row agree', () => {
  // 200, 400, 900 each disagree with the one before (×2, ×2, ×2.25). 990 is
  // within ×1.5 of 900, so the whole 990/100 = ×9.9 lands then: √9.9 = 3.14643
  assertLevels(indexOf([[100, 100, 200, 400, 900, 990], [50, 50, 50, 50, 50, 50]]),
    [100, 100, 100, 100, 100, 314.643]);
  // …and if it falls back to its old price instead, nothing ever happened.
  assertLevels(indexOf([[100, 100, 200, 400, 900, 100], [50, 50, 50, 50, 50, 50]]),
    [100, 100, 100, 100, 100, 100], 1e-9);
});

test('sealedIndex: a pending price can be confirmed after a gap', () => {
  // 200 waits, one date has no price, then 210 agrees with 200:
  // √(210/100) = 1.44914 → 144.914
  assertLevels(indexOf([[100, 100, 200, null, 210], [50, 50, 50, 50, 50]]),
    [100, 100, 100, 100, 144.914]);
});

test('sealedIndex: exactly ×1.5 and ÷1.5 need no confirmation', () => {
  assertLevels(indexOf([[100, 100, 150]]), [100, 100, 150], 1e-6);      // 150/100
  assertLevels(indexOf([[150, 150, 100]]), [100, 100, 66.667]);         // 100/150
  assertLevels(indexOf([[100, 100, 151]]), [100, 100, 100], 1e-9);      // beyond: waits
});

test('sealedIndex: a bad first price does not enter the basket', () => {
  // 9 is never confirmed; 100 then 100 agree, and joining adds ln(100/100) = 0.
  const idx = indexOf([[null, 9, 100, 100], [50, 50, 50, 50]]);
  assertLevels(idx, [100, 100, 100, 100], 1e-9);
  assert.equal(idx.count, 2);
});

test('sealedIndex: a late joiner does not move the level', () => {
  // date 2: B alone, 55/50 → 110. date 3: A joins at 500/500, both flat → 110.
  assertLevels(indexOf([[null, 500, 500], [50, 55, 55]]), [100, 110, 110], 1e-9);
});

test('sealedIndex: a missing price is carried, then catches up', () => {
  // date 3: √(110/100 × 1) = 1.048809 → 104.88. The gap comes after the product
  // has joined; a gap straight after the first price gives the same levels.
  assertLevels(indexOf([[100, 100, null, 110], [50, 50, 50, 50]]), [100, 100, 100, 104.881]);
  assertLevels(indexOf([[100, null, 110], [50, 50, 50]]), [100, 100, 104.881]);
});

test('sealedIndex: a date with no prices is skipped and the next one spans it', () => {
  const idx = indexOf([[100, null, 110], [100, null, 110]]);
  assertLevels(idx, [100, null, 110], 1e-9);
  // The only baseline is two days back, so this is not a 1-day change.
  assert.equal(idx.change1d, null);
});

test('sealedIndex: a trailing skipped date leaves asOf on the last level', () => {
  const idx = indexOf([[100, 110, null], [100, 110, null]]);
  assertLevels(idx, [100, 110, null], 1e-9);
  assert.equal(idx.asOf, '2026-08-02');
  assert.ok(Math.abs(idx.change1d - 10) < 1e-9);
});

test('sealedIndex: 7d and 30d changes compare with the level that many days back', () => {
  // One product, 100 + day number: day 30 = 130, day 23 = 123, day 0 = 100.
  // 7d: 130/123 − 1 = 5.6911%. 30d: 130/100 − 1 = 30%. 1d: 130/129 − 1 = 0.7752%.
  const idx = indexOf([Array.from({ length: 31 }, (_, i) => 100 + i)]);
  assert.ok(Math.abs(idx.change1d - 0.7752) < 0.001);
  assert.ok(Math.abs(idx.change7d - 5.6911) < 0.001);
  assert.ok(Math.abs(idx.change30d - 30) < 1e-6);
});

test('sealedIndex: a product missing too long drops out and returns without a jump', () => {
  const flat = [50, 50, 50, 50, 50, 50, 50];
  // maxMissed 2: the third miss (date 5) drops A. Its return at 140 (within ×1.5
  // of the old 100, so it would count if A were still held) needs confirming
  // first, and joining adds ln(140/140) = 0.
  const gone = indexOf([[100, 100, null, null, null, 140, 140], flat], { maxMissed: 2 });
  assertLevels(gone, [100, 100, 100, 100, 100, 100, 100], 1e-9);
  assert.equal(gone.count, 2);
  // While it is out, only B counts.
  assert.equal(indexOf([[100, 100, null, null, null], flat.slice(0, 5)], { maxMissed: 2 }).count, 1);
  // Exactly maxMissed misses is still carried: √(140/100) = 1.18322
  assertLevels(indexOf([[100, 100, null, null, 140], flat.slice(0, 5)], { maxMissed: 2 }),
    [100, 100, 100, 100, 118.322]);
});

test('sealedIndex: losing most of the basket for good pauses the index, not freezes it', () => {
  // Basket of 4, then only D is priced: 1 < ceil(4/2), so no level. With maxMissed
  // 2 the other three expire on the third such date (date 5), which leaves D
  // alone. Its move over the pause, 55/50, lands then → 110; then 60.5/55 → 121.
  const lost = [100, 100, null, null, null, null];
  const idx = indexOf([lost, lost, lost, [50, 50, 50, 50, 55, 60.5]], { maxMissed: 2 });
  assertLevels(idx, [100, 100, null, null, 110, 121], 1e-9);
  assert.equal(idx.count, 1);
});

test('sealedIndex: a repeated artefact is not confirmed by the earlier one', () => {
  // The normal price in between clears the first 9, so the second 9 is new again.
  assertLevels(indexOf([[100, 100, 9, 100, 9, 100], [50, 50, 50, 50, 50, 50]]),
    [100, 100, 100, 100, 100, 100], 1e-9);
});

test('sealedIndex: a price that returns resets the count of missed dates', () => {
  // Three misses in total but never two in a row, so maxMissed 2 is not exceeded.
  const idx = indexOf([[100, 100, null, 100, null, 100, null], Array(7).fill(50)], { maxMissed: 2 });
  assert.equal(idx.count, 2);
});

test('sealedIndex: by default 14 missed dates are carried and the 15th drops the product', () => {
  const gap = n => [[100, 100, ...Array(n).fill(null)], Array(n + 2).fill(50)];
  assert.equal(indexOf(gap(14)).count, 2);
  assert.equal(indexOf(gap(15)).count, 1);
});

test('sealedIndex: dates below minProducts do not count as missed', () => {
  // Dates 3-5 have one price (< 2), so they are skipped. On date 6 A has missed
  // one counted date, not four, and is still held when it returns on date 7:
  // (140/100 × 1 × 1)^(1/3) = 1.118689 → 111.869
  const idx = indexOf([
    [100, 100, null, null, null, null, 140],
    [50, 50, null, null, null, 50, 50],
    [20, 20, 20, 20, 20, 20, 20],
  ], { minProducts: 2, maxMissed: 2 });
  assertLevels(idx, [100, 100, null, null, null, 100, 111.869]);
});

test('sealedIndex: the half-basket bar rounds up', () => {
  // Basket of 3, one priced: 1 < ceil(3/2) = 2, so there is no level.
  assertLevels(indexOf([[100, 100, null], [100, 100, null], [50, 50, 55]]), [100, 100, null]);
});

test('sealedIndex: dropping out also forgets an unconfirmed price', () => {
  // 200 was waiting when A expired. 210 must not be confirmed by it: A is not
  // back in the basket yet, and the level stays 100 (not √(210/200) → 102.47).
  const idx = indexOf([[100, 100, 200, null, null, null, 210], Array(7).fill(50)], { maxMissed: 2 });
  assertLevels(idx, Array(7).fill(100), 1e-9);
  assert.equal(idx.count, 1);
});

test('sealedIndex: starts on the first valid date on or after the base', () => {
  // July prices are ignored and the base date itself is missing from the axis.
  const dates = ['2026-07-30', '2026-07-31', '2026-08-03', '2026-08-04'];
  const idx = indexOf([[10, 20, 100, 110]], { dates });
  assertLevels(idx, [null, null, 100, 110], 1e-9);
  assert.equal(idx.start, '2026-08-03');
});

test('sealedIndex: monthly history gives a level but no mislabelled short change', () => {
  const idx = indexOf([[100, 110]], { dates: ['2026-08-01', '2026-09-01'] });
  assertLevels(idx, [100, 110], 1e-9);
  assert.equal(idx.change1d, null);
  assert.equal(idx.change7d, null);
  assert.ok(Math.abs(idx.change30d - 10) < 1e-9);   // 31 days, within 30 ± 15
});

test('sealedIndex: no index without enough usable data', () => {
  assert.equal(sealedIndex([], {}, []), null);
  assert.equal(sealedIndex(null, null, null), null);
  assert.equal(sealedIndex([{ name: 'X', type: 'BOX' }], {}, daysFrom(3), { minProducts: 1 }), null);
  assert.equal(indexOf([[100, 110]], { dates: ['2026-04-20', '2026-07-31'] }), null); // before the base
  assert.equal(indexOf([[100]]), null);                                 // one level
  assert.equal(indexOf([[0, 0, 0]]), null);                             // zero is not a price
  assert.equal(indexOf([[0, 0, 0]], { minProducts: 0 }), null);
  assert.equal(indexOf([[100, 110]], { dates: ['Aug 2026', 'Sep 2026'] }), null); // not ISO
  const four = [[100, 110], [100, 110], [100, 110], [100, 110]];
  assert.equal(indexOf(four, { minProducts: undefined }), null);        // default needs 5
  assertLevels(indexOf([...four, [100, 110]], { minProducts: undefined }), [100, 110], 1e-9);
});

test('sealedIndex: scaling every price changes nothing', () => {
  const rows = [[100, 104, 99, 180, 185], [50, null, 53, 51, 52], [300, 310, 20, 305, 290]];
  const a = indexOf(rows);
  const b = indexOf(rows.map(r => r.map(v => (v == null ? null : v * 7.3))));
  assertLevels(b, a.values, 1e-9);
});

test('sealedIndex: later prices never revise earlier levels, and inputs are untouched', () => {
  const rows = [[100, 104, 99, 180, 185, 20, 21], [50, null, 53, 51, 52, 52, null]];
  const copy = structuredClone(rows);
  const full = indexOf(rows);
  for (let n = 2; n < 7; n++) {
    assert.deepEqual(indexOf(rows.map(r => r.slice(0, n))).values, full.values.slice(0, n));
  }
  assert.deepEqual(rows, copy);
});

test('sealedIndex: prices bouncing around a flat level do not drift upward', () => {
  // Ten products alternate 100 and 120, half out of phase, ending where they began.
  // An arithmetic chain gains (1.2 + 1/1.2)/2 = 1.0167 a day: ×2.7 after 60 days.
  const rows = Array.from({ length: 10 }, (_, k) =>
    Array.from({ length: 61 }, (_, d) => ((d + k) % 2 ? 120 : 100)));
  assert.ok(Math.abs(indexOf(rows).level - 100) < 1e-6);
  // The same with uneven noise from a fixed generator: every product returns to
  // 100 on the last date, so the level must too, whatever happened in between.
  let seed = 1;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const noisy = Array.from({ length: 10 }, () =>
    Array.from({ length: 61 }, (_, d) => (d === 0 || d === 60 ? 100 : 90 + 20 * rnd())));
  assert.ok(Math.abs(indexOf(noisy).level - 100) < 1e-6);
});

test('sealedIndexGroups: one index per type and era, packs and small groups left out', () => {
  const mk = (name, type, release) => ({ name, type, release });
  const products = [
    mk('b1', 'BOX', '2024-01-26'), mk('b2', 'BOX', '2024-01-26'),       // SV
    mk('e1', 'ETB', '2021-01-01'), mk('e2', 'ETB10', '2021-01-01'),     // SWSH
    mk('u1', 'BUNDLE', '2018-01-01'),                                   // SM, alone
    mk('p1', 'PACK', '2018-01-01'), mk('p2', 'PACK', '2014-06-01'),
  ];
  const hist = Object.fromEntries(products.map(p => [p.name, { price: [100, 100] }]));
  hist.b1.price = [100, 121];   // boxes: √1.21 = 1.1 → 110
  hist.e1.price = hist.e2.price = [100, 90];   // ETBs, both pack counts → 90
  const g = sealedIndexGroups(products, hist, daysFrom(2), { minProducts: 2 });
  assert.deepEqual(g.types.map(t => t.key), ['BOX', 'ETB']);
  assertLevels(g.types[0].index, [100, 110], 1e-9);
  assertLevels(g.types[1].index, [100, 90], 1e-9);
  // SM holds the bundle and a pack (the caller's pool decides); XY has one member.
  assert.deepEqual(g.eras.map(e => [e.key, e.label]),
    [['SV', 'Scarlet & Violet'], ['SWSH', 'Sword & Shield'], ['SM', 'Sun & Moon']]);
  assertLevels(g.eras[0].index, [100, 110], 1e-9);
  // All seven: (1.21 × 0.9 × 0.9)^(1/7) = 0.9801^(1/7) = 0.997133 → 99.713
  assertLevels(g.all, [100, 99.713]);
  assert.deepEqual(sealedIndexGroups([], {}, []), { all: null, types: [], eras: [] });
});
