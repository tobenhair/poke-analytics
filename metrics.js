// ============================================================
// metrics.js — the analytical core, as pure functions
// ============================================================
// Booster constants and the scoring/derivation math live here as the single
// source of truth, shared by index.html (loaded as an ES module) and the unit
// tests (tests/metrics.test.mjs). Keeping them in one importable file is what
// stops the browser and the tests from drifting.
//
// Every function is pure: no DOM, no module-global app state (`products`,
// `ageThreshold`). Each dependency is a parameter, so a test can call them
// directly and index.html passes its live state in at the call site.
//
// The fixed definitions (see .claude/skills/metrics-review):
//   Boosters per type   from PRODUCT_TYPES below (BOX = 36, ETB = 9, BUNDLE = 6,
//                       plus the pack-count variants ETB10/ETB8/BUNDLEDISPLAY/PACK)
//   Price / Booster     price ÷ boosters
//   SV / Booster        Set Value ÷ (Price / Booster) — threshold-independent
//   Age Weight          calcAgeWeight(age, threshold) — 0–1 youth penalty
//   Wtd. Score          SV / Booster × Age Weight — the primary ranking metric

// ── The tracked product types (the single registry) ──
// Each Type code maps to:
//   boosters  the physical pack count → drives Price/Booster and everything
//             downstream. These are physical facts about the products — fixed
//             per type, EXCEPT COLLECTION, whose pack count varies per product
//             (a Premium/Special Collection ships anywhere from ~2 to ~8 packs).
//             A product's own `packs` overrides this for any type; `boosters`
//             here is the per-type default / fallback. See resolveBoosters().
//   category  the filter/colour bucket it groups under (BOX/ETB/BUNDLE/COLLECTION/PACK).
//             Several types share one bucket on purpose — the Elite Trainer Box
//             pack-count variants all filter and colour as ETB, the Bundle
//             Display as BUNDLE — so distinguishing a variant for correct
//             booster maths never adds a filter chip or a new hue.
//   label     the short badge text. The three base types keep their familiar
//             code; the variants add the disambiguating pack count / form.
//   full      the human description (Data Entry dropdown + the Format Guide).
export const PRODUCT_TYPES = {
  BOX:           { boosters: 36, category: 'BOX',    label: 'BOX',     full: 'Booster Box (36 packs)' },
  ETB:           { boosters: 9,  category: 'ETB',    label: 'ETB',     full: 'Elite Trainer Box (9 packs)' },
  ETB10:         { boosters: 10, category: 'ETB',    label: 'ETB·10',  full: 'Elite Trainer Box (10 packs)' },
  ETB8:          { boosters: 8,  category: 'ETB',    label: 'ETB·8',   full: 'Elite Trainer Box (8 packs)' },
  BUNDLE:        { boosters: 6,  category: 'BUNDLE', label: 'BUNDLE',  full: 'Booster Bundle (6 packs)' },
  BUNDLEDISPLAY: { boosters: 60, category: 'BUNDLE', label: 'DISPLAY', full: 'Booster Bundle Display (10 bundles, 60 packs)' },
  // Variable pack count — the product's own `packs` is the real value; this 4 is
  // only the fallback when none is entered. variablePacks flags the UI to prompt
  // for it. Its own category/hue so it filters and colours distinctly.
  COLLECTION:    { boosters: 4,  category: 'COLLECTION', label: 'COLL', full: 'Collection (varies — set Packs)', variablePacks: true },
  PACK:          { boosters: 1,  category: 'PACK',   label: 'PACK',    full: 'Booster Pack (single booster)' },
};

// Valid Type codes in canonical order — the workbook/DB contract and the
// Data Entry dropdown. Iterate this rather than re-listing the strings.
export const PRODUCT_TYPE_CODES = Object.keys(PRODUCT_TYPES);

// The filter/colour buckets in display order (the board's type pills). A bucket
// may hold several types (ETB ← ETB/ETB10/ETB8, BUNDLE ← BUNDLE/BUNDLEDISPLAY).
export const TYPE_CATEGORIES = ['BOX', 'ETB', 'BUNDLE', 'COLLECTION', 'PACK'];

export function boostersFromType(type) {
  const t = PRODUCT_TYPES[type];
  return t ? t.boosters : null;
}

// The pack count actually used for a product's booster maths. A product's own
// `packs` (a positive number) overrides the per-type default — the mechanism a
// variable-pack COLLECTION needs, and a harmless manual override for any other
// type. Falls back to the type default (boostersFromType) when packs is unset.
export function resolveBoosters(product) {
  const p = Number(product && product.packs);
  return (isFinite(p) && p > 0) ? p : boostersFromType(product && product.type);
}

// The filter/colour bucket a type groups under (null for an unknown type). The
// board pills and the per-category chart colours treat a variant as its base
// form, so an ETB10 filters under "Elite Trainer" and colours green like an ETB.
export function typeCategory(type) {
  const t = PRODUCT_TYPES[type];
  return t ? t.category : null;
}

// The short badge label for a type (variants carry the disambiguating pack
// count / form). Falls back to the raw code for an unknown type.
export function typeLabel(type) {
  const t = PRODUCT_TYPES[type];
  return t ? t.label : (type != null ? String(type) : '');
}

// The promo-card value (€) actually applied to a product's pack economics:
// a non-negative number strictly below the price (so the ex-promo price stays
// positive). Returns 0 for a missing/invalid/oversized value, so a product
// without a promo — or with bad data — behaves exactly as before this existed.
export function appliedPromo(promoValue, price) {
  const v = Number(promoValue);
  if (!isFinite(v) || v <= 0) return 0;
  if (!isFinite(price) || price == null || v >= price) return 0;
  return v;
}

// 0–1 penalty for products younger than `ageThreshold` years:
//   age >= threshold → full weight (no penalty)
//   age <  threshold → linear scale from 0.10 to 1.0
export function calcAgeWeight(ageYears, ageThreshold) {
  if (ageYears >= ageThreshold) return 1.0;
  return parseFloat(Math.max(0.10, ageYears / ageThreshold).toFixed(2));
}

// Recompute each product's threshold-dependent ageWeight and score in place
// from the current ageThreshold. MUST run before the first render (see the
// ordering invariant in the metrics-review skill). svPerBooster is
// threshold-independent and is deliberately left untouched here.
export function recomputeScores(products, ageThreshold) {
  products.forEach(p => {
    p.ageWeight = calcAgeWeight(p.age, ageThreshold);
    p.score     = parseFloat((p.svPerBooster * p.ageWeight).toFixed(1));
  });
}

// ── Derive calculated product fields from raw inputs + latest snapshot ──
// Shared by the .xlsx parser and the Supabase loader so both paths compute
// price/age/pricePerBooster/svPerBooster/score identically. Mutates each
// product in place; returns an array of error strings for products missing a
// usable latest Price or Set Value (the caller decides whether to reject or
// skip them). The ageWeight/score written here are provisional — using a fixed
// 3-year threshold — because recomputeScores() overwrites them with the current
// ageThreshold before the first render.
// ── Age-fit line: least-squares SV/Booster as a function of age ──
// Ordinary least-squares regression of y (SV/Booster) on x (age in years).
// Returns { a, b, r2 } — intercept, slope, and coefficient of determination —
// or null when there are fewer than two points or the ages don't vary (a
// vertical fit is undefined). r2 (0–1, higher = tighter) is the honest
// confidence signal for how much to trust anything derived from the fit,
// including the fair price below.
export function linearFit(pts) {
  const n = pts.length;
  if (n < 2) return null;
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  pts.forEach(p => { sx += p.x; sy += p.y; sxx += p.x * p.x; sxy += p.x * p.y; });
  const denom = n * sxx - sx * sx;
  if (Math.abs(denom) < 1e-9) return null;
  const b = (n * sxy - sx * sy) / denom;
  const a = (sy - b * sx) / n;
  // R² = 1 − SSres / SStot. SStot 0 (all y equal) → a flat line fits perfectly.
  const meanY = sy / n;
  let ssRes = 0, ssTot = 0;
  pts.forEach(p => {
    const yhat = a + b * p.x;
    ssRes += (p.y - yhat) ** 2;
    ssTot += (p.y - meanY) ** 2;
  });
  const r2 = ssTot < 1e-9 ? 1 : Math.max(0, 1 - ssRes / ssTot);
  return { a, b, r2 };
}

// Below this fit quality (R²) the fair price is too speculative to lean on —
// the UI still shows it, but greyed, and flags the low confidence.
export const FAIR_PRICE_MIN_R2 = 0.25;

// The fair price *inverts* the age fit (setVal × boosters ÷ expected SV/Booster),
// so for the oldest sets — where the downward fit has decayed toward zero — the
// division amplifies ordinary fit noise into a meaningless figure (a €5k vintage
// box showing a €50k "fair price"). Vintage sealed is collector-priced and
// genuinely off the value-density line, so past a point we suppress the fair
// price rather than guess. The threshold is a fraction of the fit's *intercept*
// (its value at the young, reliable end), NOT a hardcoded age — so it is
// unit-free and, because recomputeFit() re-runs on every data load, the implied
// age limit moves automatically as the catalogue grows and the model is refit.
// See fairPriceMaxAge() for that limit in years.
export const FAIR_PRICE_MIN_EXPECTED_FRAC = 0.25;

// The age (years) beyond which the fair price is suppressed on the *current*
// fit: where the fit's expected SV/Booster falls below FAIR_PRICE_MIN_EXPECTED_
// FRAC of its intercept. Null when there's no fit or the fit doesn't decline with
// age (no cutoff needed then). Pure and derived entirely from the fit, so it
// tracks the model — this is the "moving age limit". For display/explanation.
export function fairPriceMaxAge(fit) {
  if (!fit || fit.a <= 0 || fit.b >= 0) return null;
  const minExpected = FAIR_PRICE_MIN_EXPECTED_FRAC * fit.a;
  return (fit.a - minExpected) / (-fit.b); // age where expected == minExpected
}

// How much to trust the fair price, in words rather than a statistic.
//
// The board used to render a bare "R² 0.39". R² is a term most buyers don't
// know, 0.39 is a *weak* fit, and the whole product rests on the number it
// qualifies — presenting it raw reads as more authoritative than it is. The
// number stays (in the drill-down, where there is room to explain it); the
// board gets the plain-language band.
//
// Bands: below FAIR_PRICE_MIN_R2 the verdict already ignores the fair price,
// so that boundary is the one that carries meaning; 0.5 is the second step.
export const FIT_BANDS = [
  { min: 0.5,  key: 'strong',   label: 'strong fit' },
  { min: 0.25, key: 'moderate', label: 'moderate fit' },
  { min: 0,    key: 'rough',    label: 'rough estimate' },
];

export function fitConfidence(r2) {
  if (r2 == null || isNaN(r2)) return null;
  const band = FIT_BANDS.find(b => r2 >= b.min) || FIT_BANDS[FIT_BANDS.length - 1];
  return { ...band, r2, trusted: r2 >= FAIR_PRICE_MIN_R2 };
}

// Expected SV/Booster for a product of a given age, read off the age-fit line.
// Floored at 0: a linear fit extrapolates below zero for the oldest products,
// which is not a meaningful expectation. Returns null without a fit.
export function expectedSvPerBooster(fit, age) {
  if (!fit) return null;
  return Math.max(0, fit.a + fit.b * age);
}

// ── Fair price in euros, by inverting the age-fit line ──
// The fit predicts the SV/Booster a product of this age "should" trade at.
// Since  svPerBooster = setVal × boosters ÷ price, that expected value implies
// a concrete fair price:  fairPrice = setVal × boosters ÷ expectedSvPerBooster.
// A live price above fair is expensive for the product's age; below fair, cheap.
// Returns { fair, expected, gapPct } — gapPct is the signed gap of the live
// price vs fair (negative = under fair = a better deal) — or null when it can't
// be computed (no fit, missing inputs, or a non-positive expectation that would
// divide to a meaningless/Infinite price).
export function fairPrice(product, fit) {
  const expected = expectedSvPerBooster(fit, product.age);
  if (expected == null || expected <= 0) return null;
  // Too far down the decayed fit to invert reliably → don't guess a fair price.
  // Fraction-of-intercept floor, so the age limit self-adjusts with the fit
  // (fairPriceMaxAge()). fit is non-null here (expectedSvPerBooster returned one).
  if (fit.a > 0 && expected < FAIR_PRICE_MIN_EXPECTED_FRAC * fit.a) return null;
  if (product.setVal == null || !product.boosters) return null;
  // The fit is over ex-promo SV/Booster, so setVal×boosters/expected is the fair
  // *ex-promo* (booster) price. Add the promo back so the fair price is on the
  // same basis as the full live price it's compared to — a fairly-priced
  // product then reads gap 0 (its ex-promo price == fair booster price).
  const promo = appliedPromo(product.promoValue, product.price ?? null);
  const fair = (product.setVal * product.boosters) / expected + promo;
  if (!isFinite(fair) || fair <= 0) return null;
  const gapPct = product.price != null && product.price > 0
    ? ((product.price - fair) / fair) * 100
    : null;
  return { fair, expected, gapPct };
}

// The effective € buy-below threshold of a "% below fair price" alert:
// `pct`% under the product's current fair price. Recomputes automatically as
// the age fit moves — which is the whole point of a fair alert over a fixed
// € target. Null when either input is missing (no fair price yet, no pct).
export function fairAlertTarget(fair, pct) {
  if (fair == null || pct == null) return null;
  return fair * (1 - pct / 100);
}

// ── The Board verdict: one plain-language state per product ──
// Synthesises the three signals a buyer cross-references by hand into a single
// text-first verdict: the gap to fair price (primary), the drawdown vs the
// tracked peak, and the set-value trend. Pure — the caller gathers the signals
// (fair gap from fairPrice(), drawdown/svTrend from the tracked history) and
// passes them in. Returns { label, tone, rank } where tone ∈ good|bad|neutral
// (a non-colour cue lives in the label itself) and rank orders best deal → worst
// for sorting (lower = better). fairTrusted gates the fair-price claim: when the
// age fit is weak the verdict leans on drawdown/trend only and stays neutral.
//
// Signal thresholds (percentages):
export const VERDICT = {
  UNDER_STRONG: -10, // ≤ this % vs fair → clearly under fair (a deal)
  UNDER_SOFT:    -3, // ≤ this → slightly under fair
  OVER_SOFT:      3, // ≥ this → over fair
  OVER_STRONG:   10, // ≥ this → overpriced
  NEAR_LOW:     -15, // drawdown ≤ this (≥15% off peak) → near tracked low
  SV_MOVE:        5, // |set-value trend| ≥ this → rising / falling
};

export function verdict({ fairGap, drawdown, svTrend, fairTrusted, runUp = false }) {
  const nearLow  = drawdown != null && drawdown <= VERDICT.NEAR_LOW;
  const svRising = svTrend  != null && svTrend  >=  VERDICT.SV_MOVE;
  const svFalling= svTrend  != null && svTrend  <= -VERDICT.SV_MOVE;

  // Without a trustworthy fair-price anchor, don't assert cheap/expensive —
  // fall back to the momentum signals and stay neutral. `runUp` (the sell
  // caution: price ran up while set value didn't follow) surfaces here without a
  // fair claim — it's a momentum note, so the tone stays neutral.
  if (!fairTrusted || fairGap == null) {
    if (nearLow)   return { label: 'Near tracked low', tone: 'neutral', rank: 2.3 };
    if (runUp)     return { label: 'Un-backed run-up', tone: 'neutral', rank: 2.6 };
    if (svFalling) return { label: 'Set value slipping', tone: 'neutral', rank: 2.7 };
    if (svRising)  return { label: 'Set value climbing', tone: 'neutral', rank: 2.4 };
    return { label: 'No clear edge', tone: 'neutral', rank: 2.5 };
  }

  // Primary state from the gap to fair price.
  let label, tone, rank;
  if (fairGap <= VERDICT.UNDER_STRONG)      { label = 'Under fair price';    tone = 'good';    rank = 0; }
  else if (fairGap <= VERDICT.UNDER_SOFT)   { label = 'Slightly under fair'; tone = 'good';    rank = 1; }
  else if (fairGap <  VERDICT.OVER_SOFT)    { label = 'Fair — no edge';      tone = 'neutral'; rank = 2; }
  else if (fairGap <  VERDICT.OVER_STRONG)  { label = 'Over fair price';     tone = 'bad';     rank = 3; }
  else                                      { label = 'Overpriced for age';  tone = 'bad';     rank = 4; }

  // One reinforcing clause: for a deal, flag when it's also near its low; for an
  // overpriced product, flag a falling set value (the value is eroding too), or —
  // absent that — an un-backed run-up (the price ran up without the value).
  let clause = '';
  if (tone === 'good' && nearLow)       clause = 'near tracked low';
  else if (tone === 'bad' && svFalling) clause = 'set value falling';
  else if (tone === 'bad' && runUp)     clause = 'un-backed run-up';
  else if (tone === 'neutral' && nearLow) clause = 'near tracked low';

  return { label: clause ? `${label} · ${clause}` : label, tone, rank };
}

// ── History-derived signals (momentum, drawdown, trend, buy flag) ──
// All computed from one product's tracked history object { price: [...],
// setVal: [...] } — arrays aligned to the shared snapshot date axis, with
// nulls for untracked months. Only the non-null ("tracked") values count.

function tracked(arr) {
  return (arr || []).filter(v => v != null);
}

// Signed % change from `from` to `to`, or null when it can't be computed
// (missing endpoint, or a zero base that would divide to ±Infinity).
function pctChange(from, to) {
  if (from == null || to == null || from === 0) return null;
  return (to - from) / from * 100;
}

const DAY_MS = 86400000;

// % price change over the trailing `days`-day window, measured by *calendar
// date*, not snapshot position. `series` is the tracked price history as
// ascending [{ t: epoch-ms, price }]. The baseline is the tracked snapshot
// (excluding the endpoint) whose date is nearest to (latest − days); it is
// accepted only when that snapshot is within `days`/2 of the target, so the
// window can't silently span far more time than its label claims — a
// monthly-only history returns null for 7d rather than a mislabelled
// month-long change. This date-awareness is why momentum() needs the snapshot
// dates: the history mixes a monthly XY/SM backfill with the daily Cardmarket
// ingest, so a positional look-back would be 7 days in one region and 7 months
// in another.
function pctChangeOverDays(series, days) {
  if (!series || series.length < 2) return null;
  const end = series[series.length - 1];
  const targetT = end.t - days * DAY_MS;
  let base = null, bestDiff = Infinity;
  for (let i = 0; i < series.length - 1; i++) {          // exclude the endpoint
    const diff = Math.abs(series[i].t - targetT);
    if (diff < bestDiff) { bestDiff = diff; base = series[i]; }
  }
  if (!base || bestDiff > (days / 2) * DAY_MS) return null; // no snapshot near the target
  return pctChange(base.price, end.price);
}

// Momentum & drawdown for one product (§06, the drill-down KPIs, and — via
// drawdown/svSinceFirst — two of the three Board-verdict ingredients):
//   change1d     % price change over the trailing 1 calendar day (portfolio cards)
//   change7d     % price change over the trailing 7 calendar days
//   change30d    % price change over the trailing 30 calendar days
//   sinceFirst   % price change across the whole tracked history
//   svSinceFirst % set-value change across the whole tracked history
//   drawdown     % below the tracked peak price (0 at the peak, negative below)
// `dates` aligns positionally with hist.price (the shared snapshot date axis);
// it drives the fixed windows and may be omitted (both come back null).
// Returns null with fewer than two tracked prices — no movement to measure.
export function momentum(hist, dates) {
  if (!hist) return null;
  const p  = tracked(hist.price);
  const sv = tracked(hist.setVal);
  if (p.length < 2) return null;
  const last = p[p.length - 1];
  const peak = Math.max(...p);
  // Pair each snapshot date with its price, then drop null prices — so the
  // date-based windows survive the mixed monthly/daily cadence and gaps.
  let series = null;
  if (Array.isArray(dates) && hist.price && dates.length === hist.price.length) {
    series = [];
    for (let i = 0; i < hist.price.length; i++) {
      if (hist.price[i] != null) series.push({ t: Date.parse(dates[i]), price: hist.price[i] });
    }
  }
  return {
    price: last,
    change1d:  pctChangeOverDays(series, 1),
    change7d:  pctChangeOverDays(series, 7),
    change30d: pctChangeOverDays(series, 30),
    sinceFirst: pctChange(p[0], last),
    svSinceFirst: sv.length >= 2 ? pctChange(sv[0], sv[sv.length - 1]) : null,
    drawdown: peak > 0 ? (last - peak) / peak * 100 : null,
  };
}

// Trailing moving average of a product's price history — the slow smoother the
// Aug-2026 derivative-indicator study validated: daily box returns are
// anti-persistent noise (lag-1 autocorrelation median −0.06), so a mean is the
// right filter and short-horizon oscillators (RSI/MACD/Bollinger) over-fit. Pure;
// drives the dashed "30-day avg" overlay on the drill-down price chart.
//
// AVERAGE-OF-AN-AVERAGE — by design, and disclosed. The daily price this smooths
// is itself Cardmarket's `(trend + avg)/2` blend, and `trend` is already an
// EMA-like smoother (deriveProducts in scripts/cardmarket-lib.mjs) — so this is a
// SECOND smoothing, which adds lag. That is fine for a slow *reference* line ("is
// today rich or cheap vs its own trailing month" on the very series the board
// ranks), and it is exactly why this stays presentational: the mean must NOT be
// folded back into the stored/ranked price, where a mean-of-a-blend would compound
// lag into the number everyone reads (the maintainer-gated Phase B, not done here).
//
// The window is CALENDAR-defined (trailing `windowDays` days), not positional,
// because the history mixes a monthly backfill with the daily ingest — the same
// discipline pctChangeOverDays() uses. A point is emitted at a snapshot only where
// its trailing window holds ≥ `minPoints` samples spanning ≥ half the window, so
// the line never draws a fake-smooth mean across the sparse monthly region or off a
// handful of just-started daily points (it simply doesn't exist yet there, and
// fills in as daily history deepens). `prices` aligns positionally with `dates`
// (nulls for untracked snapshots); `dates` are parseable ISO strings, ascending.
// Returns aligned { x: epoch-ms, y: mean }[] — only the emitted points, ready to
// plot on the shared time axis.
const MA_MIN_SPAN_FRAC = 0.5;
export function movingAverageSeries(prices, dates, windowDays = 30, minPoints = 10) {
  if (!Array.isArray(prices) || !Array.isArray(dates) || prices.length !== dates.length) return [];
  const pts = [];
  for (let i = 0; i < prices.length; i++) {
    if (prices[i] == null) continue;
    const t = Date.parse(dates[i]);
    if (Number.isFinite(t) && Number.isFinite(prices[i])) pts.push({ t, price: prices[i] });
  }
  if (pts.length < minPoints) return [];   // not enough tracked prices anywhere
  const winMs = windowDays * DAY_MS;
  const minSpan = winMs * MA_MIN_SPAN_FRAC;
  const out = [];
  for (let i = 0; i < pts.length; i++) {
    const end = pts[i].t;
    const from = end - winMs;
    let sum = 0, n = 0, oldest = end;
    for (let j = i; j >= 0; j--) {           // walk back while still inside the window
      if (pts[j].t < from) break;
      sum += pts[j].price; n += 1; oldest = pts[j].t;
    }
    if (n >= minPoints && (end - oldest) >= minSpan) out.push({ x: end, y: +(sum / n).toFixed(2) });
  }
  return out;
}

// Direction of the latest price move (the board's ▲/▼ arrow):
// 1 up, -1 down, 0 flat or fewer than two tracked prices.
export function trendDirection(prices) {
  const p = tracked(prices);
  if (p.length < 2) return 0;
  const last = p[p.length - 1], prev = p[p.length - 2];
  return last > prev ? 1 : last < prev ? -1 : 0;
}

// The 💰 buy-opportunity flag: price dropped while the set value held — the
// value is intact but the entry got cheaper. Thresholds in signed %:
export const BUY_SIGNAL_PRICE_DROP = -5; // price fell at least this much since the previous snapshot
export const BUY_SIGNAL_SV_HOLD    = -5; // …while set value stayed within this of its previous value
export function buySignal(hist) {
  if (!hist) return false;
  const p  = tracked(hist.price);
  const sv = tracked(hist.setVal);
  if (p.length < 2 || sv.length < 2) return false;
  const priceMove = pctChange(p[p.length - 2], p[p.length - 1]);
  const svMove    = pctChange(sv[sv.length - 2], sv[sv.length - 1]);
  return priceMove != null && svMove != null &&
         priceMove <= BUY_SIGNAL_PRICE_DROP && svMove >= BUY_SIGNAL_SV_HOLD;
}

// The 📈 sell-caution flag: the exact inverse of the buy signal — price ROSE
// while the set value did NOT follow. The value didn't back the move, so the
// price ran up on its own (a possible mispricing *up*). Deliberately a
// momentum/fundamentals signal only: it makes NO fair-price claim, so it stays
// honest even when the fair price is weak or suppressed (the sell-side mirror of
// the buy signal's honesty rule). The "meaningfully over fair price" sell case is
// already carried by the verdict (tone `bad`), so this covers the run-up the
// verdict can't see. Thresholds in signed %:
export const SELL_SIGNAL_PRICE_RISE = 5; // price rose at least this much since the previous snapshot
export const SELL_SIGNAL_SV_STALL   = 5; // …while set value rose no more than this (didn't back the price)
export function sellSignal(hist) {
  if (!hist) return false;
  const p  = tracked(hist.price);
  const sv = tracked(hist.setVal);
  if (p.length < 2 || sv.length < 2) return false;
  const priceMove = pctChange(p[p.length - 2], p[p.length - 1]);
  const svMove    = pctChange(sv[sv.length - 2], sv[sv.length - 1]);
  return priceMove != null && svMove != null &&
         priceMove >= SELL_SIGNAL_PRICE_RISE && svMove <= SELL_SIGNAL_SV_STALL;
}

// ── Sell strength: the exit-side ranking metric (the sell shortlist) ──
// The mirror of the Where-to-start buy shortlist: a single non-negative score of
// "how sell-worthy is this right now", so the catalogue can be ranked worst-first
// (most sell-worthy at the top). It blends the two exit signals the app already
// derives — how far *over* fair price the product is (a persistent overvaluation)
// and an *un-backed run-up* (a recent price spike the set value didn't follow):
//   overFair  fairGap when trusted and ≥ SELL.OVER_FAIR_MIN (a positive %), else 0
//   runUp     SELL.RUNUP_WEIGHT × change30d, only when the un-backed run-up flag
//             is set (sellSignal) and the 30-day move is positive, else 0
// strength = overFair + runUp.
//
// The honesty rule mirrors the buy side (renderOverview's deal→safe fallback and
// sellSignal's momentum-only stance): when the fair price isn't trustworthy the
// overFair term is 0, so a weak/suppressed fit falls back to the run-up term
// alone and the ranking never asserts a fair-price claim it can't stand behind.
// `p` carries { fairGap, change30d, runUp }; returns a number ≥ 0 (0 = not a
// sell candidate). Pure — the caller gathers the signals and passes them in.
export const SELL = {
  OVER_FAIR_MIN: VERDICT.OVER_SOFT,        // 3 — only count products this % or more over fair
  RUNUP_WEIGHT:  0.5,                       // a run-up % contributes half as much as an over-fair %
};
export function sellStrength(p, fairTrusted) {
  if (!p) return 0;
  const overFair = (fairTrusted && p.fairGap != null && p.fairGap >= SELL.OVER_FAIR_MIN)
    ? p.fairGap : 0;
  const runUp = (p.runUp && p.change30d != null && p.change30d > 0)
    ? SELL.RUNUP_WEIGHT * p.change30d : 0;
  return overFair + runUp;
}

// ── Data maturity: the raw "how settled is this?" facts (the buyer judges risk) ──
// A new release's set value is typically elevated just after launch and drifts
// down until the set leaves print, and thin history means less certainty — so a
// young product's fair price is both less settled and biased a little high. Rather
// than have the app take a view (it deliberately does NOT touch the verdict or the
// fair price), this surfaces the facts a buyer needs to make that call themselves:
//   snapshots     count of tracked prices (depth of evidence)
//   spanDays      days from the first to the last tracked snapshot (null with <2)
//   priceSwingPct price peak-to-trough range as % of its mean (how unsettled)
//   svSwingPct    same for set value
// A "swing" is deliberately peak-to-trough, not a net change: a value that ran up
// and back gives ~0 net but a large swing, which is exactly the instability a
// buyer weighing a young product cares about. `dates` is the shared ISO date axis
// aligned to hist.price/hist.setVal. Returns null when nothing is tracked.
export function dataMaturity(hist, dates) {
  if (!hist) return null;
  const prices = hist.price || [];
  const idx = prices.map((v, i) => (v != null ? i : -1)).filter(i => i >= 0);
  const snapshots = idx.length;
  if (!snapshots) return null;
  let spanDays = null;
  if (dates && snapshots >= 2) {
    const ms = new Date(dates[idx[snapshots - 1]]) - new Date(dates[idx[0]]);
    if (isFinite(ms)) spanDays = Math.round(ms / 86400000);
  }
  const swing = arr => {
    const xs = tracked(arr);
    if (xs.length < 2) return null;
    const min = Math.min(...xs), max = Math.max(...xs);
    const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
    return mean > 0 ? parseFloat(((max - min) / mean * 100).toFixed(1)) : null;
  };
  return { snapshots, spanDays, priceSwingPct: swing(prices), svSwingPct: swing(hist.setVal) };
}

// ── Relative value: each product's SV/Booster vs the age-fit expectation ──
// The §05 ranking: residual = actual − expected-for-age, sorted best first.
// Without a fit every expectation defaults to the product's own value
// (residual 0) — the view degrades to "no peer signal" rather than lying.
export function peerResiduals(products, fit) {
  return products.map(p => {
    const expected = fit ? expectedSvPerBooster(fit, p.age) : p.svPerBooster;
    return { name: p.name, type: p.type, age: p.age, svb: p.svPerBooster,
             expected, residual: p.svPerBooster - expected };
  }).sort((a, b) => b.residual - a.residual);
}

// ── Scenario Explorer: the what-if recomputation (§09) ──
// Same formulas as deriveProducts, applied to hypothetical inputs:
//   svPerBooster = svVal ÷ (priceVal ÷ boosters), score = svPerBooster × ageWeight.
// Uses the product's true booster count (falling back to the type constant),
// not a back-calculation from the rounded pricePerBooster. `signal` buckets the
// hypothetical score; null when priceVal is 0 (nothing meaningful to say).
export const SCENARIO_SIGNAL = { STRONG_BUY: 120, WATCH: 80, NEUTRAL: 50 };
export function scenarioOutcome(product, svVal, priceVal) {
  const boosters = product.boosters || boostersFromType(product.type);
  const ppb = boosters && priceVal > 0 ? priceVal / boosters : 0;
  const svPerBooster = ppb > 0 ? svVal / ppb : 0;
  const score = svPerBooster * product.ageWeight;
  const signal = !(priceVal > 0) ? null
    : score >= SCENARIO_SIGNAL.STRONG_BUY ? 'strong-buy'
    : score >= SCENARIO_SIGNAL.WATCH      ? 'watch'
    : score >= SCENARIO_SIGNAL.NEUTRAL    ? 'neutral'
    : 'avoid';
  return {
    svPerBooster,
    score,
    svbDelta: svPerBooster - product.svPerBooster,
    scoreDelta: score - product.score,
    signal,
  };
}

// ── Set identity & roll-up helpers (the expanded comparison views) ──
// A "set" is every product sharing a release date; there is no explicit set
// field. These pure helpers let the §06/§08 comparison charts roll products up
// to set level, and are the single source of truth for set naming (index.html's
// demoSetName delegates here) so the demo grouping and the comparison views can
// never disagree.

// The display name for a set: the longest common prefix of its members' names
// with a trailing product-type suffix stripped, e.g.
// ["Surging Sparks Booster Box", "Surging Sparks ETB"] → "Surging Sparks".
// Falls back to the first name when the members share too little to name a set.
export function setLabel(names) {
  if (!names.length) return 'New release';
  let pfx = names[0];
  for (const n of names.slice(1)) {
    let i = 0;
    while (i < pfx.length && i < n.length && pfx[i] === n[i]) i++;
    pfx = pfx.slice(0, i);
  }
  pfx = pfx.replace(/\s*[-–—]\s*$/, '').trim();
  const stripped = pfx.replace(/\s+(Elite Trainer Box|Booster Box|Booster Bundle|Bundle|ETB)$/i, '').trim();
  if (stripped.length >= 3) return stripped;
  if (pfx.length >= 3) return pfx;
  return names[0] || 'New release';
}

// Group products into sets by shared release date. Returns
// [{ release, label, members: [name…] }, …] sorted newest release first.
// Call it on the *already type-filtered* product pool so "ETB only" rolls a set
// up from its ETB members alone (and drops sets with no member in scope).
export function groupSets(products) {
  const byRelease = new Map();
  products.forEach(p => {
    if (!byRelease.has(p.release)) byRelease.set(p.release, []);
    byRelease.get(p.release).push(p.name);
  });
  const sets = [];
  for (const [release, members] of byRelease) {
    sets.push({ release, label: setLabel(members), members });
  }
  sets.sort((a, b) => (a.release < b.release ? 1 : a.release > b.release ? -1 : 0));
  return sets;
}

// Group products into eras (via eraForRelease) — the Era roll-up level for the
// comparison charts, analogous to groupSets one level up. Returns
// [{ key, label, members: [name…] }, …] in ERAS order (newest era first),
// dropping eras with no member in the (already type-filtered) pool. A product
// with no release date is skipped (it has no era).
export function groupEras(products) {
  const byEra = new Map();
  for (const p of products) {
    const era = eraForRelease(p.release);
    if (!era) continue;
    if (!byEra.has(era.key)) byEra.set(era.key, { key: era.key, label: era.label, members: [] });
    byEra.get(era.key).members.push(p.name);
  }
  return ERAS.map(e => byEra.get(e.key)).filter(Boolean);
}

// Aggregate several snapshot-aligned series (same shared date axis) into one
// mean series: at each index the mean of the non-null values across inputs, or
// null when every input is null there (a genuine gap the chart should span).
// Rolls a set's member products up into one comparison line. Rounded to 2dp to
// match the per-product series the charts already plot.
export function meanSeries(seriesList) {
  const len = seriesList.reduce((m, s) => Math.max(m, s.length), 0);
  const out = [];
  for (let i = 0; i < len; i++) {
    let sum = 0, n = 0;
    for (const s of seriesList) {
      const v = s[i];
      if (v != null && isFinite(v)) { sum += v; n++; }
    }
    out.push(n ? parseFloat((sum / n).toFixed(2)) : null);
  }
  return out;
}

// ── Eras: contiguous release-date ranges → a named TCG era ──
// The grouped board nests Era → Set → Product. Era is *derived* from a product's
// release date (no stored field, nothing to hand-maintain), each era starting at
// its first set's release. Listed newest-first so the boundary search returns the
// first era whose start is on/before the date.
export const ERAS = [
  { key: 'ME',   label: 'Mega Evolution',   from: '2025-09-26' },
  { key: 'SV',   label: 'Scarlet & Violet', from: '2023-03-31' },
  { key: 'SWSH', label: 'Sword & Shield',   from: '2020-02-07' },
  { key: 'SM',   label: 'Sun & Moon',       from: '2017-02-03' },
  { key: 'XY',   label: 'XY',               from: '2014-02-05' },
];

// The era a release date falls in, or null with no date. Dates before the XY era
// fall back to the oldest era we track (XY) — we have nothing earlier, and a
// separate pre-XY bucket would be a lone mislabelled row until such data exists.
export function eraForRelease(release) {
  if (!release) return null;
  const d = String(release).slice(0, 10);
  return ERAS.find(e => d >= e.from) || ERAS[ERAS.length - 1];
}

// Aggregate stats for a group of products (one era or one set) — the numbers on
// the grouped board's collapsible headline rows, so the overview is legible
// before you expand. Pure; the caller passes the already-scoped product list.
//   count        number of products
//   meanSvb      mean SV/Booster (a ratio — currency-independent, safe to average)
//   meanFairGap  mean fair-price gap over products that have one (signed %)
//   underFair    how many are under fair price (fairGap < 0)
//   minPrice/maxPrice  € price range (absolute — the caller converts for display)
export function groupStats(products) {
  const svb    = products.map(p => p.svPerBooster).filter(v => v != null && isFinite(v));
  const gaps   = products.map(p => p.fairGap).filter(v => v != null);
  const prices = products.map(p => p.price).filter(v => v != null);
  const mean = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    count:       products.length,
    meanSvb:     svb.length  ? parseFloat(mean(svb).toFixed(1))  : null,
    meanFairGap: gaps.length ? parseFloat(mean(gaps).toFixed(0)) : null,
    underFair:   products.filter(p => p.fairGap != null && p.fairGap < 0).length,
    minPrice:    prices.length ? Math.min(...prices) : null,
    maxPrice:    prices.length ? Math.max(...prices) : null,
  };
}

// ── The sealed index: is the market up or down? ──
// One chain-linked, equal-weighted PRICE index, 100 on INDEX.BASE. Each date's
// move is the geometric mean of the basket's price relatives, so a listing that
// joins or leaves doesn't move the level, and a price that bounces +x/−x nets to
// zero (an arithmetic mean would drift upward on noise alone).
// The rules and their reasons: .claude/rules/metrics.md, "Sealed index".
export const INDEX = {
  BASE: '2026-08-01',  // first day of daily ingestion
  MIN_PRODUCTS: 5,     // fewer priced products than this → no level that date
  MAX_MISSED: 14,      // index dates a missing price is carried before it drops out
  CONFIRM_RATIO: 1.5,  // a move beyond ×1.5 or ÷1.5 waits for the next price to agree
};

const ISO_DATE = /^\d{4}-\d{2}-\d{2}/;

// The caller passes the pool (sealed products only: analysisProducts()). Returns
// null with fewer than two levels, otherwise
//   values      (number|null)[] aligned to histDates, unrounded; null before the
//               start and on dates with too few prices
//   start/asOf  the ISO dates of the first and the last level
//   level       the level at asOf
//   count       products in the basket at asOf (a confirmed price, maybe carried)
//   change1d/change7d/change30d  % up to asOf, by pctChangeOverDays(); null when
//               no level sits near the start of that window
// A level depends only on prices up to its own date, so later data never revises it.
export function sealedIndex(products, historicalData, histDates, opts = {}) {
  const { base = INDEX.BASE, minProducts = INDEX.MIN_PRODUCTS,
          maxMissed = INDEX.MAX_MISSED, confirmRatio = INDEX.CONFIRM_RATIO } = opts;
  const dates = histDates || [];
  // ref: the last accepted price (null = not in the basket). pending: a price
  // still waiting for a second one to agree. missed: index dates since a price.
  const basket = (products || []).map(p => ({
    prices: (historicalData && historicalData[p.name] && historicalData[p.name].price) || [],
    ref: null, pending: null, missed: 0,
  }));
  // Compared in logs so up and down are symmetric; the tolerance keeps the
  // boundary inclusive in both directions despite floating-point error.
  const limit = Math.log(confirmRatio) + 1e-9;
  const near = (x, y) => y != null && Math.abs(Math.log(x / y)) <= limit;
  const inBasket = () => basket.filter(b => b.ref != null).length;

  const values = dates.map(() => null);
  const levels = [];                       // [{ t, price, date }], the non-null values
  let level = 100;

  for (let i = 0; i < dates.length; i++) {
    const date = String(dates[i]);
    // Text that isn't an ISO date can't be compared with the base.
    if (!ISO_DATE.test(date) || date.slice(0, 10) < base) continue;
    const priceOf = b => (Number.isFinite(b.prices[i]) && b.prices[i] > 0 ? b.prices[i] : null);

    const priced = basket.filter(b => priceOf(b) != null).length;
    if (priced === 0 || priced < minProducts) continue;   // no usable date: nothing ages

    // Ageing comes before the half-basket bar. Otherwise, if most of the basket
    // vanished for good, every later date would fail the bar, nobody would ever
    // expire, and the index would stay frozen.
    for (const b of basket) {
      if (priceOf(b) != null) b.missed = 0;
      else if (++b.missed > maxMissed) { b.ref = null; b.pending = null; }
    }
    if (priced < Math.ceil(inBasket() / 2)) continue;

    let sum = 0;
    for (const b of basket) {
      const x = priceOf(b);
      if (x == null) continue;                            // carried: a zero move
      if (near(x, b.ref)) sum += Math.log(x / b.ref);
      else if (near(x, b.pending)) sum += Math.log(x / (b.ref ?? b.pending));
      else { b.pending = x; continue; }                   // unconfirmed: a zero move
      b.ref = x;
      b.pending = null;
    }
    const n = inBasket();
    if (levels.length && n) level *= Math.exp(sum / n);   // the first level is 100
    values[i] = level;
    levels.push({ t: Date.parse(date), price: level, date: date.slice(0, 10) });
  }

  if (levels.length < 2) return null;
  return {
    values,
    start: levels[0].date,
    asOf:  levels[levels.length - 1].date,
    level,
    count: inBasket(),
    change1d:  pctChangeOverDays(levels, 1),
    change7d:  pctChangeOverDays(levels, 7),
    change30d: pctChangeOverDays(levels, 30),
  };
}

// The whole-pool index plus one per product type and per era, each computed from
// its own members only. Returns { all, types: [{ key, index }],
// eras: [{ key, label, index }] }: types in TYPE_CATEGORIES order without PACK,
// eras newest first, groups too small for an index dropped. `all` may be null.
export function sealedIndexGroups(products, historicalData, histDates, opts = {}) {
  const pool = products || [];
  const index = members => sealedIndex(members, historicalData, histDates, opts);
  return {
    all: index(pool),
    types: TYPE_CATEGORIES.filter(key => key !== 'PACK')
      .map(key => ({ key, index: index(pool.filter(p => typeCategory(p.type) === key)) }))
      .filter(g => g.index),
    eras: groupEras(pool)
      .map(({ key, label, members }) => {
        const names = new Set(members);
        return { key, label, index: index(pool.filter(p => names.has(p.name))) };
      })
      .filter(g => g.index),
  };
}

// ── Data-quality guards (Data Entry + the workbook validator) ──
// Best-effort plausibility checks on the hand-entered data. They warn, never
// block: the maintainer decides. Mirrored as non-fatal warnings in
// scripts/validate-workbook.mjs so CI surfaces them too.

// A gap between consecutive snapshots longer than this reads as a silently
// skipped month (the cadence is monthly; 45 gives a month plus slack).
export const SNAPSHOT_GAP_DAYS = 45;

// Gaps in the snapshot cadence: consecutive tracked dates further apart than
// maxDays. dates: ISO YYYY-MM-DD strings (order-independent). Returns
// [{ from, to, days }] oldest first — empty when the cadence held.
export function snapshotGaps(dates, maxDays = SNAPSHOT_GAP_DAYS) {
  const sorted = [...(dates || [])].filter(Boolean).sort();
  const gaps = [];
  for (let i = 1; i < sorted.length; i++) {
    const days = Math.round((new Date(sorted[i]) - new Date(sorted[i - 1])) / 86400000);
    if (days > maxDays) gaps.push({ from: sorted[i - 1], to: sorted[i], days });
  }
  return gaps;
}

// A product whose SV/Booster is off by more than this factor vs its set
// siblings likely has the wrong Type: products of one release share the same
// singles market, so their SV/Booster should land in the same region — a
// mistyped ETB-as-BOX shifts it by 4×.
export const TYPE_OUTLIER_RATIO = 2.5;

// Same-set SV/Booster consistency check. For every release with ≥2 scored
// members, compare each member against the median of its *siblings*
// (leave-one-out, so the suspect can't drag the baseline toward itself; in a
// pair both sides get flagged — the guard can't tell which one is wrong).
// Returns [{ name, type, svPerBooster, peerMedian, factor }] sorted most
// extreme first — empty when every set is internally consistent.
export function typeOutliers(products, ratio = TYPE_OUTLIER_RATIO) {
  const median = xs => {
    const s = [...xs].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  const scored = products.filter(p => p.svPerBooster != null && isFinite(p.svPerBooster));
  const out = [];
  for (const set of groupSets(scored)) {
    if (set.members.length < 2) continue;
    const members = set.members.map(n => scored.find(p => p.name === n));
    for (const p of members) {
      const peers = members.filter(m => m !== p).map(m => m.svPerBooster);
      const med = median(peers);
      if (!(med > 0)) continue;
      const factor = p.svPerBooster / med;
      if (factor >= ratio || factor <= 1 / ratio) {
        out.push({ name: p.name, type: p.type, svPerBooster: p.svPerBooster,
                   peerMedian: med, factor });
      }
    }
  }
  out.sort((a, b) => Math.max(b.factor, 1 / b.factor) - Math.max(a.factor, 1 / a.factor));
  return out;
}

export function deriveProducts(newProducts, newHistoricalData) {
  const derivationErrors = [];
  const today = new Date();
  newProducts.forEach(p => {
    const hist     = newHistoricalData[p.name];
    // Per-product `packs` overrides the type default (variable-pack COLLECTION).
    const boosters = resolveBoosters(p);

    // Latest non-null price and setVal from historical data
    const latestPrice  = hist ? [...hist.price].reverse().find(v => v != null)  : null;
    const latestSetVal = hist ? [...hist.setVal].reverse().find(v => v != null) : null;
    // Promo value is a per-snapshot series too (the promo card's own moving
    // market price, fetched daily like price/setVal) — take the latest non-null.
    // A product with no promo has no `promo` array, so this is null → no promo.
    const latestPromo  = hist && hist.promo ? [...hist.promo].reverse().find(v => v != null) : null;

    if (latestPrice  == null) derivationErrors.push(`"${p.name}": no valid Price found in Historical Data`);
    if (latestSetVal == null) derivationErrors.push(`"${p.name}": no valid Set Value found in Historical Data`);

    if (latestPrice != null && latestSetVal != null && boosters) {
      const releaseDate = new Date(p.release);
      const ageYears    = parseFloat(((today - releaseDate) / (1000 * 60 * 60 * 24 * 365.25)).toFixed(2));
      const ageWeight   = parseFloat((ageYears >= 3 ? 1.0 : Math.max(0.10, ageYears / 3)).toFixed(2));
      // A promo card bundled into the product (an ETB's stamped promo, say) is
      // NOT part of the set's singles, so its cost inflates the price against the
      // boosters it's judged on. Subtract its latest tracked value to isolate the
      // pack economics; the full price stays on p.price (what the buyer pays —
      // portfolio/alerts/display need it). appliedPromo() clamps to [0, price) so
      // a bad/oversized value can never drive the ex-promo price to zero.
      const promoEur        = appliedPromo(latestPromo, latestPrice);
      const pricePerBooster = (latestPrice - promoEur) / boosters;
      const svPerBooster    = latestSetVal / pricePerBooster;
      const score           = parseFloat((svPerBooster * ageWeight).toFixed(1));

      p.boosters        = boosters;
      p.promoValue      = promoEur;                 // normalised (0 when none/invalid)
      p.age             = ageYears;
      p.price           = latestPrice;
      p.setVal          = latestSetVal;
      p.pricePerBooster = parseFloat(pricePerBooster.toFixed(1));
      p.svPerBooster    = parseFloat(svPerBooster.toFixed(1));
      p.ageWeight       = ageWeight;
      p.score           = score;
    }
  });
  return derivationErrors;
}

// ── Portfolio balancer: concentration & fair-price-aware rebalancing ──
// Pure helpers for the signed-in Portfolio tab. The caller enriches its holdings
// with each product's set/era/type and fair-price gap and passes plain rows in;
// nothing here touches the DOM or app globals.

// ≥ this share of portfolio value sitting in a single bucket → a concentration
// flag ("X% of your value rides on one set"). 40% is deliberately conservative:
// below it a single set's crash can't sink the whole position.
export const OVER_EXPOSED_SHARE = 0.4;

// Sum value & cost per bucket and each bucket's share of the totals.
// rows: [{ bucket, value, cost }] (one per holding). Returns
// { totalValue, totalCost, buckets: [{ bucket, value, cost, valueShare, costShare, over }] }
// sorted by value desc; `over` flags buckets at/above OVER_EXPOSED_SHARE of value.
// Shares are 0 (not NaN) for an empty or zero-value portfolio.
export function concentrationShares(rows) {
  const map = new Map();
  let totalValue = 0, totalCost = 0;
  for (const r of rows) {
    const v = Number(r.value) || 0, c = Number(r.cost) || 0;
    totalValue += v; totalCost += c;
    const b = map.get(r.bucket) || { bucket: r.bucket, value: 0, cost: 0 };
    b.value += v; b.cost += c;
    map.set(r.bucket, b);
  }
  const buckets = [...map.values()].map(b => ({
    bucket: b.bucket,
    value: b.value,
    cost: b.cost,
    valueShare: totalValue > 0 ? b.value / totalValue : 0,
    costShare:  totalCost  > 0 ? b.cost  / totalCost  : 0,
    over: totalValue > 0 && b.value / totalValue >= OVER_EXPOSED_SHARE,
  }));
  buckets.sort((a, b) => b.value - a.value);
  return { totalValue, totalCost, buckets };
}

// Rank rebalance buys: products under fair price that diversify the position.
// products: [{ name, type, setKey, fairGap, fairTrusted }]. `opts`:
//   overSets/overTypes — Sets of bucket keys flagged over-exposed (excluded, as
//     buying into them wouldn't rebalance);
//   heldSets — Set of set keys already held (unheld sets rank first);
//   limit — max suggestions (default 5).
// Only trusted, under-fair-price (gap ≤ VERDICT.UNDER_SOFT) products qualify;
// results are sorted new-set-first, then best deal (most negative gap).
export function rebalanceSuggestions(products, opts = {}) {
  const overSets  = opts.overSets  || new Set();
  const overTypes = opts.overTypes || new Set();
  const heldSets  = opts.heldSets  || new Set();
  const limit     = opts.limit != null ? opts.limit : 5;
  return products
    .filter(p => p.fairTrusted && p.fairGap != null && p.fairGap <= VERDICT.UNDER_SOFT)
    .filter(p => !overSets.has(p.setKey) && !overTypes.has(p.type))
    .map(p => ({ ...p, newSet: !heldSets.has(p.setKey) }))
    .sort((a, b) => (a.newSet !== b.newSet ? (a.newSet ? -1 : 1) : a.fairGap - b.fairGap))
    .slice(0, limit);
}

// ── Portfolio value over time (the change chart) ──
// Total € value of the given holdings at each snapshot date: each holding valued
// at qty × its tracked price, with gaps carry-filled from the nearest known
// price (forward, then backward for leading gaps) so the line is continuous
// rather than dropping to zero on a missing snapshot. Values the *current*
// basket back across history (acquisition dates aren't tracked). holdings:
// { name: { quantity } }; historicalData: { name: { price: [...] } } aligned to
// the shared date axis. Returns number[] of length dateCount, or [] when nothing
// is valuable. Display-only currency conversion happens in the caller; € here.
function carryFill(arr, n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(arr && arr[i] != null ? arr[i] : null);
  let last = null;
  for (let i = 0; i < n; i++) { if (out[i] != null) last = out[i]; else if (last != null) out[i] = last; }
  let next = null;
  for (let i = n - 1; i >= 0; i--) { if (out[i] != null) next = out[i]; else if (next != null) out[i] = next; }
  return out;
}

export function portfolioValueSeries(holdings, historicalData, dateCount) {
  const totals = new Array(dateCount).fill(0);
  let any = false;
  for (const [name, h] of Object.entries(holdings || {})) {
    const qty  = Number(h && h.quantity) || 0;
    const hist = historicalData ? historicalData[name] : null;
    if (!qty || !hist || !hist.price) continue;
    const filled = carryFill(hist.price, dateCount);
    for (let i = 0; i < dateCount; i++) {
      if (filled[i] != null) { totals[i] += filled[i] * qty; any = true; }
    }
  }
  return any ? totals : [];
}

// Trailing 1d / 7d / 30d % change of the current holdings' total value. Values the
// holdings at every tracked snapshot (portfolioValueSeries — current quantities
// valued back across history, same basis as the value-over-time chart) and
// measures the change by *calendar date* with the same window rule as
// momentum(), so it survives the mixed monthly/daily snapshot cadence. `dates`
// aligns positionally with the snapshot axis. Each figure is null until its
// window is covered (or when there are no holdings). % is FX-neutral (a ratio),
// so no currency conversion is involved.
export function portfolioValueChange(holdings, historicalData, dates) {
  const empty = { change1d: null, change7d: null, change30d: null };
  if (!Array.isArray(dates) || dates.length < 2) return empty;
  const totals = portfolioValueSeries(holdings, historicalData, dates.length);
  if (!totals.length) return empty;
  const series = [];
  for (let i = 0; i < totals.length; i++) {
    if (totals[i] != null) series.push({ t: Date.parse(dates[i]), price: totals[i] });
  }
  return {
    change1d:  pctChangeOverDays(series, 1),
    change7d:  pctChangeOverDays(series, 7),
    change30d: pctChangeOverDays(series, 30),
  };
}

// ── Realised P&L: the closed side of the portfolio ──
// Sums a user's recorded disposals (sales). Each sale carries the quantity sold,
// the sale price per unit, and the cost basis per unit *at the time of sale* (the
// holding's weighted-average cost, drawn down at sale — the buy editor already
// blends to that average). Realised P&L for a sale is (salePrice − costBasis) ×
// quantity; the totals are the lifetime figures shown beside unrealised P&L.
// Pure and currency-agnostic: every amount is in the canonical unit (€), so a
// display-currency conversion happens at render time, not here. Returns
// { realised, proceeds, cost, units } — units is the total quantity sold.
export function realisedPnL(sales) {
  const out = { realised: 0, proceeds: 0, cost: 0, units: 0 };
  (sales || []).forEach(s => {
    const qty  = Number(s && s.quantity);
    const sp   = Number(s && s.salePrice);
    const cb   = Number(s && s.costBasis);
    if (!isFinite(qty) || qty <= 0 || !isFinite(sp) || !isFinite(cb)) return;
    out.proceeds += sp * qty;
    out.cost     += cb * qty;
    out.units    += qty;
  });
  out.realised = out.proceeds - out.cost;
  return out;
}

// ── Transaction ledger: the unified buy/sell history ──
// Merge the buy events (purchases) and sell events (sales) into one chronological
// ledger, newest first, each line carrying its P&L:
//   sell → *realised* gain, (salePrice − costBasis) × quantity
//   buy  → *unrealised* mark-to-market vs the product's latest price,
//          (latest − unitPrice) × quantity — null when the latest price is unknown
// `purchases`: [{ id, name, quantity, unitPrice, boughtOn }] (append-only buy log);
// `sales`: [{ id, name, quantity, salePrice, costBasis, soldOn }] (the disposals
// realisedPnL already sums). `latestByName`: { name: latestPrice(€) } for the buy
// marks. Every amount is canonical € (a display-currency conversion happens at
// render, not here). Returns
//   [{ id, date, kind:'buy'|'sell', name, quantity, unitPrice, costBasis,
//      pnl, pnlKind:'realised'|'unrealised' }]
// sorted by date descending (ties keep buys-before-sells, then insertion order).
export function buildLedger(purchases, sales, latestByName) {
  const latest = latestByName || {};
  const buys = (purchases || []).map(b => {
    const qty = Number(b && b.quantity), up = Number(b && b.unitPrice);
    const lp  = latest[b && b.name];
    const pnl = (lp != null && isFinite(lp) && isFinite(qty) && isFinite(up))
      ? (lp - up) * qty : null;
    return { id: b && b.id, date: b && b.boughtOn, kind: 'buy', name: b && b.name,
             quantity: qty, unitPrice: up, costBasis: up, pnl, pnlKind: 'unrealised',
             // opening rows are a display reconstruction of a holding that predates
             // the buy log (see index.html) — passed through so the UI can label
             // them and keep them non-removable.
             opening: !!(b && b.opening) };
  });
  const sells = (sales || []).map(s => {
    const qty = Number(s && s.quantity), sp = Number(s && s.salePrice), cb = Number(s && s.costBasis);
    const pnl = (isFinite(qty) && isFinite(sp) && isFinite(cb)) ? (sp - cb) * qty : null;
    return { id: s && s.id, date: s && s.soldOn, kind: 'sell', name: s && s.name,
             quantity: qty, unitPrice: sp, costBasis: cb, pnl, pnlKind: 'realised' };
  });
  return [...buys, ...sells].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}
