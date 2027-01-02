// Signed-in load: read products / snapshots / the user's own rows, pivot the
// snapshot rows back into the aligned per-product series, and hand them to
// applyNewData() — the same path the workbook takes.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { applyNewData, populateCurrencySelect, setDataSource, setStatus } from '../app.js';
import { allSnapshots } from './client.js';
import { loadNews } from './news.js';
import { state } from '../core/state.js';
import { deriveProducts } from '../../metrics.js';

// Load every product + snapshot for the signed-in user and hand them to the
// same applyNewData() path the .xlsx loader uses. Pivots the normalized
// snapshot rows back into the aligned price[]/setVal[] arrays the app expects.
export async function loadFromSupabase() {
  const [prodRes, snapRes, setRes, holdRes, alertRes, salesRes, purchasesRes] = await Promise.all([
    state.sbClient.from('products').select('*').order('release', { ascending: true }),
    allSnapshots(),
    state.sbClient.from('user_settings').select('*').maybeSingle(),
    state.sbClient.from('holdings').select('*'),
    state.sbClient.from('alerts').select('*'),
    // Sales is optional infrastructure: an older deployment without the table
    // just leaves the Realised P&L tile at €0 and the ledger's sell lines empty
    // (handled below), never throws.
    state.sbClient.from('sales').select('*'),
    // Purchases is likewise optional: an older deployment without the table leaves
    // the buy half of the Transaction Log empty (opening rows are synthesised from
    // the holdings below), never throwing.
    state.sbClient.from('purchases').select('*'),
  ]);
  if (prodRes.error) throw prodRes.error;
  if (snapRes.error) throw snapRes.error;

  const productList = prodRes.data || [];
  const snapList    = snapRes.data || [];

  // Apply saved age threshold (if any) before deriving/rendering.
  if (setRes && !setRes.error && setRes.data && setRes.data.age_threshold != null) {
    state.ageThreshold = parseFloat(setRes.data.age_threshold);
    const slider = document.getElementById('age-threshold-slider');
    if (slider) slider.value = state.ageThreshold;
    const disp = document.getElementById('age-threshold-display');
    if (disp) disp.textContent = state.ageThreshold.toFixed(1);
  }
  // Apply saved portfolio currency (tolerates a pre-migration DB with no column).
  if (setRes && !setRes.error && setRes.data && setRes.data.currency) {
    state.displayCurrency = setRes.data.currency;
    populateCurrencySelect();
  }

  // Distinct snapshot dates, chronologically.
  const newHistDates = [...new Set(snapList.map(s => s.snapshot_date))].sort();

  state.sbProductIds = {};
  state.productCmIds = {};
  state.productExpIds = {};
  state.productPromoCmIds = {};
  state.productLocked = {};
  state.productPacks = {};
  state.productPriceRef = {};
  const newHistoricalData = {};
  const newLinks = {};
  const newProducts = productList.map(p => {
    state.sbProductIds[p.name] = p.id;
    if (p.cardmarket_product_id != null) state.productCmIds[p.name] = p.cardmarket_product_id;
    if (p.cardmarket_expansion_id != null) state.productExpIds[p.name] = p.cardmarket_expansion_id;
    if (Array.isArray(p.cardmarket_promo_product_ids) && p.cardmarket_promo_product_ids.length) {
      state.productPromoCmIds[p.name] = p.cardmarket_promo_product_ids.map(Number);
    }
    if (p.price_locked) state.productLocked[p.name] = true;
    if (p.packs != null) state.productPacks[p.name] = p.packs;
    const byDate = {};
    snapList.filter(s => s.product_id === p.id).forEach(r => { byDate[r.snapshot_date] = r; });
    newHistoricalData[p.name] = {
      price:  newHistDates.map(d => byDate[d]?.price ?? null),
      setVal: newHistDates.map(d => byDate[d]?.set_value ?? null),
      // Promo card's own moving value per snapshot (fetched daily by the ingestion
      // job); deriveProducts takes the latest for the ex-promo pack economics.
      promo:  newHistDates.map(d => byDate[d]?.promo_value ?? null),
    };
    // Latest snapshot's advisory data (thin-liquidity flag + reference prices).
    const lastDate = Object.keys(byDate).sort().at(-1);
    if (lastDate) {
      const r = byDate[lastDate];
      state.productPriceRef[p.name] = {
        lowLiq: !!r.low_liquidity,
        avg: r.price_avg != null ? Number(r.price_avg) : null,
        low: r.price_low != null ? Number(r.price_low) : null,
      };
    }
    if (p.cardmarket_url) newLinks[p.name] = p.cardmarket_url;
    return {
      name: p.name, type: String(p.type).toUpperCase(), release: p.release,
      // packs (nullable) overrides the type's default booster count in
      // deriveProducts (variable-pack COLLECTION); null = use the type default.
      packs: p.packs != null ? Number(p.packs) : null,
      // promoValue is derived from the per-snapshot promo series (hist.promo) in
      // deriveProducts — no static per-product promo any more.
      boosters: null, age: null, price: null, setVal: null,
      pricePerBooster: null, svPerBooster: null, ageWeight: null, score: null,
    };
  });

  // Pivot the user's private holdings into a name-keyed map (product_id → name
  // via the id map we just built). Rows whose product no longer exists are
  // dropped. applyNewData() → renderPortfolio() reads this.
  const idToName = {};
  Object.entries(state.sbProductIds).forEach(([name, id]) => { idToName[id] = name; });
  state.holdings = {};
  const holdingCreatedAt = {};   // name → the holding row's date, for opening ledger rows
  (holdRes && !holdRes.error ? holdRes.data || [] : []).forEach(h => {
    const name = idToName[h.product_id];
    if (name) {
      state.holdings[name] = { quantity: Number(h.quantity), costBasis: Number(h.cost_basis) };
      if (h.created_at) holdingCreatedAt[name] = String(h.created_at).slice(0, 10);
    }
  });
  state.alerts = {};
  (alertRes && !alertRes.error ? alertRes.data || [] : []).forEach(a => {
    const name = idToName[a.product_id];
    if (name) state.alerts[name] = {
      type:   a.alert_type === 'fair' ? 'fair' : 'fixed',
      target: a.target_price != null ? Number(a.target_price) : null,
      pct:    a.below_pct    != null ? Number(a.below_pct)    : null,
    };
  });
  // Recorded disposals (the closed side). Rows whose product no longer exists are
  // dropped. A `sales` read error (older deployment without the table) leaves the
  // Realised P&L tile at €0 and the ledger's sell lines empty — it never blocks
  // the load.
  state.sales = [];
  (salesRes && !salesRes.error ? salesRes.data || [] : []).forEach(s => {
    const name = idToName[s.product_id];
    if (name) state.sales.push({
      id: s.id, name, quantity: Number(s.quantity),
      salePrice: Number(s.sale_price), costBasis: Number(s.cost_basis),
      soldOn: s.sold_on,
    });
  });
  // Recorded buy events (the buy half of the Transaction Log). Optional table —
  // an older deployment without it leaves this empty.
  state.purchases = [];
  (purchasesRes && !purchasesRes.error ? purchasesRes.data || [] : []).forEach(p => {
    const name = idToName[p.product_id];
    if (name) state.purchases.push({
      id: p.id, name, quantity: Number(p.quantity),
      unitPrice: Number(p.unit_price), boughtOn: p.bought_on,
    });
  });
  // Opening positions: a holding that predates the buy log has no purchase row, so
  // the ledger would miss its buy side. Reconstruct ONE opening entry per such
  // holding (full current quantity at its blended cost) so the history isn't
  // blank. These are display-only — flagged `opening`, never persisted, and not
  // individually removable (removing would desync from the holding). holdings
  // stays the source of truth for the current position; this only fills the log.
  const loggedNames = new Set(state.purchases.map(p => p.name));
  Object.entries(state.holdings).forEach(([name, h]) => {
    if (loggedNames.has(name)) return;
    state.purchases.push({
      id: 'opening-' + (state.sbProductIds[name] || name),
      name, quantity: Number(h.quantity), unitPrice: Number(h.costBasis),
      boughtOn: holdingCreatedAt[name] || new Date().toISOString().slice(0, 10),
      opening: true,
    });
  });

  // Derive metrics; keep only products that have at least one usable snapshot.
  deriveProducts(newProducts, newHistoricalData);
  const usable = newProducts.filter(p => p.price != null && p.setVal != null);

  if (!usable.length) {
    // Empty (new) account: the sample data stays on screen, so the banner has
    // to stay up — this is exactly the case where it would be mistaken for real.
    setDataSource('sample', 'Your cloud account has no products yet — add them in Data Entry, then “Save to cloud”.');
    setStatus('analysis-status', 'Signed in — no cloud data yet. Add products in Data Entry, then “Save to cloud”.', false);
    if (window.__hideAppLoader) window.__hideAppLoader();
    return;
  }
  applyNewData({ newProducts: usable, newHistoricalData, newHistDates, newLinks });
  setDataSource('cloud');
  // No "Loaded N products" pill — the boot splash covered the load, and its
  // removal signals ready; the status pill disrupted the aesthetics (the ask).
  if (window.__hideAppLoader) window.__hideAppLoader();
  loadNews();   // fire-and-forget; reveals + fills the News tab when it returns
}
