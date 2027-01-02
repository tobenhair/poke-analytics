// The Transaction Log: the buy / sell ledger (metrics.js buildLedger), its
// append-only purchase rows, and the CSV export.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { setStatus } from '../app.js';
import { fmt, money, round2, withSign } from '../core/format.js';
import { pnlColor } from '../core/palette.js';
import { state } from '../core/state.js';
import { removeSale, renderPortfolio } from './holdings.js';
import { buildLedger } from '../../metrics.js';

// The Transaction Log leads with the most recent LEDGER_TOP_N and expands to the
// full history on demand (like the Holdings "Most Valuable" and Concentration
// "top N" collapses), so a long ledger doesn't dominate the bottom of the tab.
const LEDGER_TOP_N = 5;

// ── Purchases / buy events (the buy half of the Transaction Log) ──
// Append-only, mirroring sales. A buy-more pushes a row here (commitHolding);
// removePurchase drops just that ledger line (it does NOT touch the holding —
// the log is a record beside the aggregate, not its source of truth).
function removePurchase(id) {
  const i = state.purchases.findIndex(p => p.id === id);
  if (i < 0) return;
  state.purchases.splice(i, 1);
  renderPortfolio();
  deletePurchaseRow(id);
}

export async function persistPurchase(purchase) {
  if (!state.sbUser) return;
  const pid = state.sbProductIds[purchase.name];
  if (!pid) return;
  const { error } = await state.sbClient.from('purchases').insert({
    id: purchase.id, user_id: state.sbUser.id, product_id: pid,
    quantity: purchase.quantity, unit_price: purchase.unitPrice, bought_on: purchase.boughtOn,
  });
  setStatus('portfolio-status', error ? '✕ Buy save failed: ' + error.message : '✓ Buy recorded', !!error);
}

async function deletePurchaseRow(id) {
  if (!state.sbUser) return;
  const { error } = await state.sbClient.from('purchases').delete().eq('user_id', state.sbUser.id).eq('id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// Latest € price per product (the buy-side mark-to-market basis for the ledger).
function latestPriceByName() {
  const m = {};
  state.products.forEach(p => { if (p.price != null) m[p.name] = p.price; });
  return m;
}

// The Transaction Log — the unified buy/sell history (metrics.js buildLedger).
// A sell shows realised P&L, a buy shows unrealised mark-to-market vs the latest
// price; opening rows (a holding that predates the log) are reconstructed and
// non-removable. Reads `purchases` + `sales`; wired from renderPortfolio().
export function renderLedger() {
  const wrap  = document.getElementById('ledger-table-wrap');
  const empty = document.getElementById('ledger-empty');
  const tbody = document.getElementById('ledger-tbody');
  const badge = document.getElementById('ledger-badge');
  if (!tbody) return;
  const all = buildLedger(state.purchases, state.sales, latestPriceByName());
  if (badge) badge.textContent = all.length ? `${all.length} transaction${all.length === 1 ? '' : 's'}` : 'no transactions';
  if (empty) empty.style.display = all.length ? 'none' : '';
  if (wrap)  wrap.style.display  = all.length ? '' : 'none';
  // Lead with the most recent few (already newest-first); "View all" expands.
  const collapsed = all.length > LEDGER_TOP_N && !state.ledgerShowAll;
  const rows = collapsed ? all.slice(0, LEDGER_TOP_N) : all;
  const body = rows.map(e => {
    const typeTxt = e.kind === 'sell' ? 'Sell' : (e.opening ? 'Buy · opening' : 'Buy');
    const pnlCell = e.pnl == null
      ? `<span style="color:var(--muted)">—</span>`
      : `<span style="color:${pnlColor(e.pnl)}">${withSign(money(Math.abs(e.pnl)), e.pnl)}</span>`;
    // Opening rows are a reconstruction of the current holding, so they can't be
    // removed independently (that would desync from the holding).
    const remove = e.opening ? ''
      : `<button class="portfolio-remove-btn ledger-remove-btn" data-id="${e.id}" data-kind="${e.kind}" aria-label="Remove this ${e.kind} of ${e.name}">✕</button>`;
    return `<tr>
      <td>${e.date}</td>
      <td class="product-name" title="${e.name}">${e.name}</td>
      <td>${typeTxt}</td>
      <td class="num">${fmt(e.quantity, 0)}</td>
      <td class="num">${money(e.unitPrice)}</td>
      <td class="num">${pnlCell}</td>
      <td>${remove}</td>
    </tr>`;
  }).join('');
  // A full-width footer toggle in its own row, matching the Holdings/Concentration
  // "show all / show fewer" affordance (.board-more-btn).
  const moreRow = all.length > LEDGER_TOP_N
    ? `<tr class="ledger-more-row"><td colspan="7"><button type="button" class="board-more-btn ledger-toggle" data-show="${state.ledgerShowAll ? '0' : '1'}">${
        state.ledgerShowAll ? `Show recent ${LEDGER_TOP_N} ▴` : `View all ${all.length} transactions ▾`}</button></td></tr>`
    : '';
  tbody.innerHTML = body + moreRow;
  tbody.querySelectorAll('.ledger-remove-btn').forEach(btn =>
    btn.addEventListener('click', () =>
      btn.dataset.kind === 'sell' ? removeSale(btn.dataset.id) : removePurchase(btn.dataset.id)));
  const toggle = tbody.querySelector('.ledger-toggle');
  if (toggle) toggle.addEventListener('click', () => {
    state.ledgerShowAll = toggle.dataset.show === '1';
    renderLedger();
  });
}

// Export the whole ledger as a CSV download — one row per transaction, canonical
// € (everything is stored in €; the display currency is a render-time view). Same
// one-function, client-side pattern as the .xlsx export.
export function exportLedgerCsv() {
  const rows = buildLedger(state.purchases, state.sales, latestPriceByName());
  const header = ['Date', 'Type', 'Product', 'Quantity', 'Unit Price (EUR)', 'Cost Basis (EUR)', 'P&L Kind', 'P&L (EUR)'];
  const esc = v => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [header.join(',')];
  rows.forEach(e => lines.push([
    e.date,
    e.kind === 'sell' ? 'Sell' : (e.opening ? 'Buy (opening)' : 'Buy'),
    e.name, e.quantity, e.unitPrice, e.costBasis, e.pnlKind,
    e.pnl == null ? '' : round2(e.pnl),
  ].map(esc).join(',')));
  const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = 'transaction-log.csv';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

// Wired once at start-up (app.js).
export function wireLedger() {
  document.getElementById('ledger-csv-btn').addEventListener('click', exportLedgerCsv);
}
