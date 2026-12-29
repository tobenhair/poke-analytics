// ALL mutable app state, in one object. ES modules can't share a reassignable
// `let` across files, so every module reads and writes `state.x`: this file is
// the one list of everything the app remembers, and every write is greppable
// (`state.activeType =`). Chart instances, timers and caches are NOT here —
// they stay private to the module that owns them.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only.

import { sampleProducts, sampleHistoricalData, sampleHistDates } from './sample-data.js';

export const state = {
  // ── The dataset ──
  // Starts as the hardcoded sample; the workbook / cloud loaders replace the
  // contents in place (applyNewData()). histDates is chronological (ascending)
  // in every loader — latest = last index.
  products: sampleProducts,
  historicalData: sampleHistoricalData,
  histDates: sampleHistDates,
  // Where the numbers on screen came from. The sample data is indistinguishable
  // from tracked data once rendered, so while this is 'sample' the page says so
  // in a banner that doesn't scroll away (setDataSource()).
  dataSource: 'sample', // 'sample' | 'workbook' | 'cloud'
  dataSourceWhy: 'Loading the tracked workbook…',

  // ── Scope facets (faceted filtering) ──
  // Applied in visibleProducts() via passesScope(), so each narrows every
  // analytical view, not just the board. Each discrete facet shows a live count.
  activeType: "ALL",    // a type category (BOX / ETB / …) or 'ALL'
  activeEra: "ALL",     // an ERAS key or 'ALL'
  activeSet: "ALL",     // a setLogoKey or 'ALL'
  // Ranges are canonical € / years (null = open end) — typed inputs stay €.
  priceMin: null,
  priceMax: null,
  ageMin: null,
  ageMax: null,

  // ── The board ──
  sortKey: "score",
  searchTerm: "",       // name/set search (case-insensitive substring), every lens
  verdictFilter: "all", // by verdict tone: all | good | neutral | bad
  // §01 is one panel with three lenses; applyBoardLens() shows the active one.
  boardLens: 'value',   // 'value' | 'relative' | 'momentum'
  // Top-N + "show all": the board leads with the best BOARD_TOP_N products flat
  // and expands to the full Era → Set → Product tree on demand. A live search
  // bypasses the cap. Shared across lenses.
  boardShowAll: false,
  showMoreFilters: false, // the "More filters" advanced-facet disclosure
  // The Relative/Momentum lenses' comparison bar chart rolls up by set or product.
  boardChartMode: 'set', // 'set' | 'product'
  // Expanded tree keys (era key, and `${eraKey}::${setKey}`), one pair per lens.
  // Empty = a pure era overview; a live search force-expands everything.
  expandedEras: new Set(),
  expandedSets: new Set(),
  relvalExpandedEras: new Set(),
  relvalExpandedSets: new Set(),
  momentumExpandedEras: new Set(),
  momentumExpandedSets: new Set(),

  // ── Cross-filter selection (PowerBI-style) ──
  // One shared set of product names, edited by every board row's checkbox and by
  // the comparison charts' pickers: both comparison views plot it and the §02
  // scatter highlights it. Session-only, capped at COMPARE_CAP (the palette).
  selectedProducts: new Set(),

  // ── Scoring and the analysis views ──
  ageThreshold: 1,      // years until the age weight reaches 1.0
  // The age fit (SV/Booster ~ age) with its R², recomputed once per data load by
  // recomputeFit(). The board's fair price, the scatter line and the relative
  // value table all read this one fit, so they can never disagree.
  ageFit: null,
  startLens: 'safe',    // Where-to-start lens: 'safe' | 'deal' | 'value' | 'sell'
  // Time-range window per time-series chart (days, 0 = all); see time-axis.js.
  chartRange: { hist: 0, svb: 0, portfolio: 0, drill: 0, zoom: 0 },
  drillProduct: null,   // the product the drill-down shows (null = closed)
  // The what-if sandbox in the drill-down, scoped to the product on screen
  // (renderDrill() sets it, then calls initScenario()).
  scenarioProduct: sampleProducts[0].name,

  // ── Display currency (display-only: € is the only stored unit) ──
  displayCurrency: 'EUR',
  fxRates: { EUR: 1 },  // EUR → currency multipliers; EUR always present
  // Why the last FX fetch failed (for the UI note and the error beacon); null
  // when rates loaded or before the fetch has run.
  fxError: null,

  // ── Signed-in user's portfolio (private, per-user RLS) ──
  // Loaded by loadFromSupabase(); empty in static/xlsx mode.
  holdings: {},         // name → { quantity, costBasis }
  alerts: {},           // name → the buy target (fixed € price or % under fair)
  // Recorded disposals, append-only: { id, name, quantity, salePrice, costBasis,
  // soldOn }. Drive the Realised P&L tile and the ledger's sell lines.
  sales: [],
  // Recorded buy events, append-only: { id, name, quantity, unitPrice, boughtOn }.
  // `holdings` stays the source of truth for the current position; a buy-more
  // appends here, an edit-in-place (a correction, not an event) does not.
  purchases: [],
  portfolioEditName: null, // holding the editor is editing (null = add / buy more)
  portfolioSellName: null, // holding the editor is recording a sale for
  // Collapses: Holdings shows the top MOST_VALUABLE_N, Concentration the top
  // CONC_TOP_N per group, the ledger the latest LEDGER_TOP_N, until expanded.
  portfolioShowAll: false,
  balancerShowAll: { set: false, era: false, type: false },
  ledgerShowAll: false,

  // ── Data Entry buffers (admin; applied by Save to cloud / the xlsx export) ──
  entryData: {},        // name → { price, setVal } typed this session
  pendingProducts: [],  // products added this session (not yet in `products`)
  productUrls: {},      // name → Cardmarket URL
  // Cardmarket ids that drive the automated ingestion:
  productCmIds: {},     // name → idProduct (the product's own price)
  productExpIds: {},    // name → idExpansion (the singles that make up Set Value)
  // name → number[]: the promo single(s) bundled into the product. The daily job
  // sums their avg30 into snapshots.promo_value, subtracted from price for the
  // pack economics. Empty / absent = no promo.
  productPromoCmIds: {},
  // name → true: the daily job leaves this price alone (set by hand) — the
  // override for thin-liquidity products. Persisted to products.price_locked.
  productLocked: {},
  // name → pack count, overriding the type default (a COLLECTION needs it).
  productPacks: {},
  // name → { lowLiq, avg, low } from the newest snapshot, for the thin-liquidity
  // review. Display only.
  productPriceRef: {},

  // ── Supabase session ──
  sbClient: null,       // the JS client (created after the SDK loads)
  sbUser: null,         // the signed-in auth user, or null
  sbProductIds: {},     // product name → DB uuid (for writing snapshots)
  sbLoadedUserId: null, // whose data is loaded (guards token-refresh reloads)
  newsItems: [],        // headlines from the public `news` table (loadNews())
};
