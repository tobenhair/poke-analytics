// Writes to the cloud: the admin's Save to cloud (the Data Entry buffers),
// Resolve ids and Sync catalog (the Cardmarket Edge Functions), and the user's
// display-currency choice.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { setStatus } from '../app.js';
import { reportClientError } from './beacons.js';
import { loadFromSupabase } from './load.js';
import { state } from '../core/state.js';
import { confirmIfIncomplete, confirmSuspiciousEntries, renderEntryTable, todayLabel } from '../entry/data-entry.js';

// Persist the chosen currency to the user's own settings row (best-effort;
// per-user via RLS, mirrors persistHolding). No-op when signed out.
export async function persistCurrency() {
  if (!state.sbUser) return;
  const { error } = await state.sbClient.from('user_settings')
    .upsert({ user_id: state.sbUser.id, currency: state.displayCurrency }, { onConflict: 'user_id' });
  if (error) setStatus('portfolio-status', 'Currency not saved: ' + error.message, true);
}

// Write the current Data Entry state (new products, entered snapshot values,
// Cardmarket links, age threshold) to Supabase, then reload from the cloud.
export async function saveToSupabase() {
  if (!state.sbUser) { setStatus('entry-status', 'Sign in to save to the cloud', true); return; }
  if (!confirmSuspiciousEntries('Save to cloud')) return;
  if (!confirmIfIncomplete('Save to cloud')) return;
  const btn = document.getElementById('save-cloud-btn');
  const snapLabel = document.getElementById('snapshot-label').value.trim() || todayLabel();
  try {
    if (btn) btn.disabled = true;
    setStatus('entry-status', 'Saving to cloud…', false);

    // 1. Insert brand-new (pending) products, capturing their DB ids.
    const newOnes = state.pendingProducts.filter(p => !state.products.find(ep => ep.name === p.name));
    for (const p of newOnes) {
      const { data, error } = await state.sbClient.from('products')
        .insert({ name: p.name, type: p.type, release: p.release,
                  packs: state.productPacks[p.name] ?? null,
                  cardmarket_url: state.productUrls[p.name] || null,
                  cardmarket_product_id: state.productCmIds[p.name] ?? null,
                  cardmarket_expansion_id: state.productExpIds[p.name] ?? null,
                  cardmarket_promo_product_ids: state.productPromoCmIds[p.name]?.length ? state.productPromoCmIds[p.name] : null,
                  price_locked: !!state.productLocked[p.name] })
        .select('id').single();
      if (error) throw error;
      state.sbProductIds[p.name] = data.id;
    }

    // 2. Update Cardmarket link + product/expansion ids + price-lock on existing
    //    products (whichever the admin has touched).
    const metaNames = new Set([...Object.keys(state.productUrls), ...Object.keys(state.productCmIds), ...Object.keys(state.productExpIds), ...Object.keys(state.productPromoCmIds), ...Object.keys(state.productLocked), ...Object.keys(state.productPacks)]);
    for (const name of metaNames) {
      const id = state.sbProductIds[name];
      if (!id || newOnes.find(p => p.name === name)) continue;
      const { error } = await state.sbClient.from('products')
        .update({ cardmarket_url: state.productUrls[name] || null,
                  packs: state.productPacks[name] ?? null,
                  cardmarket_product_id: state.productCmIds[name] ?? null,
                  cardmarket_expansion_id: state.productExpIds[name] ?? null,
                  cardmarket_promo_product_ids: state.productPromoCmIds[name]?.length ? state.productPromoCmIds[name] : null,
                  price_locked: !!state.productLocked[name] })
        .eq('id', id);
      if (error) throw error;
    }

    // 3. Upsert this snapshot's entered values (one row per product per date).
    const rows = [];
    Object.entries(state.entryData).forEach(([name, d]) => {
      const id = state.sbProductIds[name];
      if (!id) return;
      if (d.price == null && d.setVal == null) return;
      rows.push({
        product_id: id, snapshot_date: snapLabel,
        price: d.price ?? null, set_value: d.setVal ?? null,
      });
    });
    if (rows.length) {
      const { error } = await state.sbClient.from('snapshots')
        .upsert(rows, { onConflict: 'product_id,snapshot_date' });
      if (error) throw error;
    }

    // 4. Persist the age-threshold setting.
    const { error: setErr } = await state.sbClient.from('user_settings')
      .upsert({ user_id: state.sbUser.id, age_threshold: state.ageThreshold });
    if (setErr) throw setErr;

    // 5. Reset the entry buffers and reload the authoritative cloud state.
    state.entryData = {};
    state.pendingProducts = [];
    await loadFromSupabase();
    renderEntryTable();
    setStatus('entry-status', '✓ Saved to cloud — ' + rows.length + ' value(s) for “' + snapLabel + '”'
               + (newOnes.length ? ', ' + newOnes.length + ' new product(s)' : ''), false);
  } catch (err) {
    console.error('Cloud save failed:', err);
    reportClientError({ message: 'Cloud save failed: ' + (err.message || err), stack: err.stack });
    setStatus('entry-status', '✕ Cloud save failed: ' + (err.message || err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Resolve ids: auto-fill missing CM ID / Exp ID from Cardmarket ──
// Invokes the `cardmarket-resolve-ids` Edge Function, which name-matches every
// product missing an id against Cardmarket's catalogue and writes the ids back
// (NULLs only — manual pins are never overwritten). Reloads so the filled ids
// show in the grid. Admin-only; enforced server-side (the function checks
// is_admin()). This is what makes bulk-adding products hands-off.
export async function resolveCardmarketIds() {
  const btn = document.getElementById('resolve-ids-btn');
  if (btn) btn.disabled = true;
  setStatus('entry-status', 'Resolving Cardmarket ids…', false);
  try {
    const { data, error } = await state.sbClient.functions.invoke('cardmarket-resolve-ids');
    if (error) throw error;
    const filled = data && data.filled != null ? data.filled : 0;
    const unresolved = (data && data.unresolved) || [];
    await loadFromSupabase();
    renderEntryTable();
    let msg = `✓ Resolved ${filled} id set(s)`;
    if (unresolved.length) msg += ` — ${unresolved.length} still unmatched: ${unresolved.map(u => u.name).join(', ')} (enter by hand)`;
    setStatus('entry-status', msg, unresolved.length > 0);
  } catch (err) {
    console.error('Resolve ids failed:', err);
    reportClientError({ message: 'Resolve ids failed: ' + (err.message || err), stack: err.stack });
    setStatus('entry-status', '✕ Resolve ids failed: ' + (err.message || err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── Sync catalog: cache each set's card list from Cardmarket ──
// Invokes the `cardmarket-catalog-refresh` Edge Function, which stream-reads
// Cardmarket's singles bulk file (in Supabase, bounded memory) and stores, per
// expansion id on the products, the single-card ids that make up Set Value. The
// daily ingestion job then sums over those without ever loading that file. Run
// this after saving a newly-added product's expansion id. Admin-only; the write
// boundary is enforced server-side (the function checks is_admin()).
export async function syncCatalog() {
  const btn = document.getElementById('sync-catalog-btn');
  if (btn) btn.disabled = true;
  setStatus('entry-status', 'Syncing catalog from Cardmarket… (this reads a large file, ~1 min)', false);
  try {
    const { data, error } = await state.sbClient.functions.invoke('cardmarket-catalog-refresh');
    if (error) throw error;
    const n = data && data.expansions != null ? data.expansions : 0;
    const cards = data && data.cards != null ? data.cards : 0;
    setStatus('entry-status', `✓ Catalog synced — ${n} set(s), ${cards} card(s) cached`, false);
  } catch (err) {
    console.error('Catalog sync failed:', err);
    reportClientError({ message: 'Catalog sync failed: ' + (err.message || err), stack: err.stack });
    setStatus('entry-status', '✕ Catalog sync failed: ' + (err.message || err), true);
  } finally {
    if (btn) btn.disabled = false;
  }
}
