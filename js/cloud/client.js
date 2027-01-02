// The optional Supabase connection: the config gate (SB_ENABLED — blank config
// = the static/xlsx app, no network), the SDK loader, and the paginated read every
// large table needs (PostgREST caps a response at the project's Max rows).
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { state } from '../core/state.js';

export const SB_CFG     = window.SUPABASE_CONFIG || {};

export const SB_ENABLED = !!(SB_CFG.url && SB_CFG.anonKey);

const SB_SDK_URL = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/dist/umd/supabase.min.js';

export function loadSupabaseSdk() {
  return new Promise((resolve, reject) => {
    if (window.supabase) return resolve(window.supabase);
    const s = document.createElement('script');
    s.src = SB_SDK_URL;
    s.onload  = () => window.supabase ? resolve(window.supabase)
                                      : reject(new Error('Supabase SDK loaded but global missing'));
    s.onerror = () => reject(new Error('Failed to load the Supabase SDK from CDN'));
    document.head.appendChild(s);
  });
}

// Supabase/PostgREST caps a single response at the project's "Max rows" setting
// (1000 by default). The snapshots table passed that a while ago, so a plain
// select('*') silently returned a truncated, arbitrarily-ordered ~1000-row
// subset — dropping many products' most recent daily rows and breaking the
// short price-change windows (1d/7d need the very latest snapshots). Page through
// with an explicit total order so every row loads regardless of the cap. (This is
// also the "Data volume at scale" item — here it was an active correctness bug.)
export async function fetchAllRows(makeQuery, pageSize = 1000) {
  const all = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    all.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: all, error: null };
}

// A total order for stable snapshot pagination: (product_id, snapshot_date) is
// unique per the schema (one reading per product per date).
export const allSnapshots = () => fetchAllRows(() => state.sbClient.from('snapshots').select('*')
  .order('snapshot_date', { ascending: true }).order('product_id', { ascending: true }));
