// Portfolio holdings (signed-in): the summary tiles, the holding cards and the
// Most-Valuable list, and the add / buy-more / edit / sell editor with its
// auto-saved rows. The data lives in core/state.js (holdings, sales, purchases).
// Unrealised P&L = (latest tracked price − cost basis) × quantity — derived, never stored.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { analysisProducts, fairPriceTrusted, setStatus } from '../app.js';
import { computeMomentum } from '../analysis/lenses.js';
import { SET_LOGO_SKU_RE, ensureSetLogos, setLogoKey } from '../core/sets.js';
import { openDrill } from '../drill/drill.js';
import { fmt, money, round2, typeBadge, withSign } from '../core/format.js';
import { pnlColor } from '../core/palette.js';
import { state } from '../core/state.js';
import { renderBalancer } from './balancer.js';
import { persistPurchase, renderLedger } from './ledger.js';
import { renderPortfolioValueChart } from './value-chart.js';
import { portfolioValueChange, realisedPnL, typeLabel } from '../../metrics.js';

// The Holdings list condenses to the top MOST_VALUABLE_N by value once a
// portfolio holds more than that; "View all" expands it.
const MOST_VALUABLE_N = 4;

export function portfolioRows() {
  return Object.entries(state.holdings).map(([name, h]) => {
    const p    = state.products.find(pp => pp.name === name);
    const now  = p && p.price != null ? p.price : null;   // latest whole-unit price
    const qty  = Number(h.quantity)  || 0;
    const cost = Number(h.costBasis) || 0;
    const costValue = cost * qty;
    const curValue  = now != null ? now * qty : null;
    const pnl       = curValue != null ? curValue - costValue : null;
    const pnlPct    = (now != null && cost > 0) ? (now - cost) / cost : null;
    return { name, type: p ? p.type : null, qty, cost, now, costValue, curValue, pnl, pnlPct,
      fairGap: p ? p.fairGap : null };
  }).sort((a, b) => (b.curValue ?? 0) - (a.curValue ?? 0));
}

// Fill the searchable product picker's datalist (typeahead options). The <input>
// keeps whatever the user has typed; we only rebuild the suggestion list.
// Holdings are sealed products; loose packs are reference-only.
function populatePortfolioSelect() {
  const list = document.getElementById('portfolio-product-options');
  if (!list) return;
  list.innerHTML = '';
  analysisProducts().forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.name;
    list.appendChild(opt);
  });
}

export function renderPortfolio() {
  const grid = document.getElementById('portfolio-cards');
  const summaryEl = document.getElementById('portfolio-summary');
  if (!grid || !summaryEl) return;
  populatePortfolioSelect();

  const rows = portfolioRows();
  const totalCost = rows.reduce((s, r) => s + r.costValue, 0);
  const totalNow  = rows.reduce((s, r) => s + (r.curValue ?? 0), 0);
  const totalPnl  = totalNow - totalCost;
  const totalPct  = totalCost > 0 ? totalPnl / totalCost : null;

  // Trailing 7d/30d change of the whole basket's value, date-windowed like the
  // momentum table (percentages are FX-neutral, so no currency conversion).
  const valChg = portfolioValueChange(state.holdings, state.historicalData, state.histDates);
  const chgSpan = v => v == null
    ? '<span style="color:var(--muted)">—</span>'
    : `<span style="color:${pnlColor(v)}">${withSign(fmt(Math.abs(v), 1) + '%', v)}</span>`;

  // Realised P&L across every recorded sale (lifetime) — shown even when all
  // holdings are closed, so a fully-sold portfolio still reports its result.
  const realised = realisedPnL(state.sales);
  const holdingTiles = rows.length ? `
    <div class="portfolio-tile"><div class="lbl">Cost basis</div><div class="val">${money(totalCost)}</div></div>
    <div class="portfolio-tile">
      <div class="lbl">Current value</div>
      <div class="val">${money(totalNow)}</div>
      <div class="sub" style="color:var(--muted)">1d ${chgSpan(valChg.change1d)} · 7d ${chgSpan(valChg.change7d)} · 30d ${chgSpan(valChg.change30d)}</div>
    </div>
    <div class="portfolio-tile">
      <div class="lbl">Unrealised Profit & Loss</div>
      <div class="val" style="color:${pnlColor(totalPnl)}">${withSign(money(Math.abs(totalPnl)), totalPnl)}</div>
      <div class="sub" style="color:${pnlColor(totalPnl)}">${totalPct != null ? withSign((Math.abs(totalPct) * 100).toFixed(1) + '%', totalPnl) : '—'}</div>
    </div>` : '';
  // Realised Profit & Loss is a permanent summary tile (shown whenever the
  // summary is — i.e. any holdings or sales), reading €0 until the first sale.
  const realisedTile = (rows.length || state.sales.length) ? `
    <div class="portfolio-tile">
      <div class="lbl">Realised Profit & Loss</div>
      <div class="val" style="color:${pnlColor(realised.realised)}">${withSign(money(Math.abs(realised.realised)), realised.realised)}</div>
      <div class="sub" style="color:var(--muted)">${state.sales.length ? `${realised.units} unit${realised.units === 1 ? '' : 's'} sold` : 'no sales yet'}</div>
    </div>` : '';
  summaryEl.style.display = (rows.length || state.sales.length) ? '' : 'none';
  summaryEl.innerHTML = holdingTiles + realisedTile;

  // A large portfolio would push Concentration / Alerts / Transaction Log off
  // the screen, so by default the Holdings list leads with a condensed "Most
  // Valuable" list of the top few (rows are already value-sorted). "View all"
  // expands to the full card grid; only condensed when there are more than
  // MOST_VALUABLE_N holdings (below that the condensed list == the full one).
  const condensed = rows.length > MOST_VALUABLE_N && !state.portfolioShowAll;
  grid.classList.toggle('mv-collapsed', condensed);
  if (!rows.length) {
    grid.innerHTML = `<div class="portfolio-empty">No holdings yet — search a product, enter quantity and the price you paid, then “Add”.</div>`;
  } else if (condensed) {
    grid.innerHTML = mostValuableList(rows);
  } else {
    grid.innerHTML = rows.map(r => holdingCard(r)).join('')
      + (rows.length > MOST_VALUABLE_N
          ? `<button type="button" class="board-more-btn mv-toggle" data-show="0">Show most valuable only ▴</button>`
          : '');
  }

  fillHoldingLogos();
  grid.querySelectorAll('.row-open').forEach(btn =>
    btn.addEventListener('click', () => openDrill(btn.dataset.product)));
  grid.querySelectorAll('.portfolio-edit-btn').forEach(btn =>
    btn.addEventListener('click', () => startPortfolioEdit(btn.dataset.product)));
  grid.querySelectorAll('.portfolio-remove-btn').forEach(btn =>
    btn.addEventListener('click', () => removeHolding(btn.dataset.product)));
  grid.querySelectorAll('.portfolio-sell-btn').forEach(btn =>
    btn.addEventListener('click', () => startPortfolioSell(btn.dataset.product)));
  const mvToggle = grid.querySelector('.mv-toggle');
  if (mvToggle) mvToggle.addEventListener('click', () => {
    state.portfolioShowAll = mvToggle.dataset.show === '1';
    renderPortfolio();
  });

  renderPortfolioValueChart();
  renderBalancer(rows);
  renderLedger();
}

// One holding card. The value is the hero figure; P&L is coloured beside it; a
// fair-price chip ties the position to the app's north star (only when the fit
// is trusted — a chip on an ignored fair price would mislead). The name opens
// the drill-down (same as every other product surface); edit/remove reuse the
// existing buttons/wiring.
function holdingCard(r) {
  const col = r.pnl != null ? pnlColor(r.pnl) : 'var(--muted)';
  const chip = (fairPriceTrusted() && r.fairGap != null)
    ? `<span class="holding-chip" style="color:${r.fairGap < 0 ? 'var(--accent4)' : r.fairGap > 0 ? 'var(--accent2)' : 'var(--muted)'}">${
        r.fairGap === 0 ? 'at fair' : `${Math.abs(r.fairGap)}% ${r.fairGap < 0 ? 'under' : 'over'} fair`}</span>`
    : '';
  // Trailing 1d/7d/30d price change (date-windowed). Value change == price change
  // since quantity is constant. Each is `—` until its window is covered.
  const m = computeMomentum(r.name);
  const chgCol = v => v == null ? 'var(--muted)' : v > 0.05 ? 'var(--accent4)' : v < -0.05 ? 'var(--accent2)' : 'var(--muted)';
  const seg = (lbl, v) => `<span><span class="mom-lbl">${lbl}</span> <span style="color:${chgCol(v)}">${v == null ? '—' : (v > 0 ? '+' : '') + fmt(v, 1) + '%'}</span></span>`;
  const momStrip = `<div class="holding-mom">${seg('1d', m?.change1d)}${seg('7d', m?.change7d)}${seg('30d', m?.change30d)}</div>`;
  return `
    <article class="holding-card">
      <img class="holding-logo" data-product="${r.name}" alt="" hidden>
      <div class="holding-top">
        <div class="holding-id">
          <button type="button" class="row-open holding-name" data-product="${r.name}" aria-haspopup="dialog" title="${r.name}">${r.name}</button>
          ${typeBadge(r.type)}
        </div>
        ${chip}
      </div>
      <div class="holding-figures">
        <div>
          <div class="holding-lbl">Value</div>
          <div class="holding-value">${r.curValue != null ? money(r.curValue) : '—'}</div>
        </div>
        <div class="holding-pnl" style="color:${col}">
          <div class="holding-pnl-num">${r.pnl != null ? withSign(money(Math.abs(r.pnl)), r.pnl) : '—'}</div>
          <div class="holding-pnl-pct">${r.pnlPct != null ? withSign((Math.abs(r.pnlPct) * 100).toFixed(1) + '%', r.pnl) : ''}</div>
        </div>
      </div>
      ${momStrip}
      <div class="holding-foot">
        <span class="holding-meta">${r.qty} × ${r.now != null ? money(r.now) : '—'} · cost ${money(r.cost)}/u</span>
        <span class="holding-actions">
          <button class="portfolio-sell-btn" data-product="${r.name}" aria-label="Record a sale of ${r.name}">Sell</button>
          <button class="portfolio-edit-btn" data-product="${r.name}" aria-label="Edit ${r.name}"><svg class="icon" aria-hidden="true"><use href="#i-entry"/></svg></button>
          <button class="portfolio-remove-btn" data-product="${r.name}" aria-label="Remove ${r.name}">✕</button>
        </span>
      </div>
    </article>`;
}

// The condensed "Most Valuable" list — the top MOST_VALUABLE_N holdings by
// current value (rows arrive value-sorted), each a drill-down row showing name,
// type, current value and P&L%. Reuses the .row-open hook (so the shared
// querySelectorAll('.row-open') wiring opens the drill-down) and pnlColor for
// the same colour meaning as the full cards. Footer button expands to the grid.
function mostValuableList(rows) {
  const items = rows.slice(0, MOST_VALUABLE_N).map(r => {
    const col = r.pnl != null ? pnlColor(r.pnl) : 'var(--muted)';
    const gain = r.pnlPct != null
      ? `<span class="mv-gain" style="color:${col}">${withSign((Math.abs(r.pnlPct) * 100).toFixed(1) + '%', r.pnl)}</span>`
      : `<span class="mv-gain" style="color:var(--muted)">—</span>`;
    return `
    <button type="button" class="row-open mv-row" data-product="${r.name}" aria-haspopup="dialog" title="${r.name}">
      <span class="mv-id">
        <span class="mv-name">${r.name}</span>
        <span class="mv-sub">${typeLabel(r.type)}</span>
      </span>
      <span class="mv-fig">
        <span class="mv-value">${r.curValue != null ? money(r.curValue) : '—'}</span>
        ${gain}
      </span>
    </button>`;
  }).join('');
  return `<div class="mv-head">Most valuable</div><div class="mv-list">${items}</div>` +
    `<button type="button" class="board-more-btn mv-toggle" data-show="1">View all ${rows.length} holdings ▾</button>`;
}

// Best-effort set logos on the holding cards — same TCGdex source and name
// resolution as the drill-down (ensureSetLogos + setLogoKey). Each card's <img>
// starts hidden and is un-hidden only on a successful load, so an unmatched,
// offline or blocked logo just leaves the name + type badge (never a broken
// image). Re-run on every render; the once-per-session cache makes it cheap.
function fillHoldingLogos() {
  const grid = document.getElementById('portfolio-cards');
  if (!grid) return;
  ensureSetLogos().then(map => {
    grid.querySelectorAll('.holding-logo').forEach(img => {
      const name = img.dataset.product;
      const base = name && map[setLogoKey(name)];
      if (!base) return;                                 // unmatched → text identity
      img.onload  = () => { img.hidden = false; };
      img.onerror = () => { img.hidden = true; };
      img.alt = name.replace(SET_LOGO_SKU_RE, '').trim() + ' set logo';
      img.src = base + '.png';
    });
  });
}

// Load a holding into the editor to correct its exact quantity / cost.
function startPortfolioEdit(name) {
  const h = state.holdings[name];
  if (!h) return;
  state.portfolioEditName = name;
  const sel = document.getElementById('portfolio-product-select');
  sel.value = name; sel.disabled = true;
  document.getElementById('portfolio-qty').value  = h.quantity;
  document.getElementById('portfolio-cost').value = h.costBasis;
  document.getElementById('portfolio-add-btn').textContent = '✓ Save changes';
  document.getElementById('portfolio-cancel-btn').style.display = '';
  document.getElementById('portfolio-qty').focus();
}

export function exitPortfolioEdit() {
  state.portfolioEditName = null;
  state.portfolioSellName = null;
  const sel = document.getElementById('portfolio-product-select');
  if (sel) sel.disabled = false;
  const qtyEl = document.getElementById('portfolio-qty');
  const costEl = document.getElementById('portfolio-cost');
  qtyEl.value = ''; costEl.value = '';
  // Restore the add/buy-more labelling (sell mode repurposes these fields).
  qtyEl.placeholder = 'Qty'; qtyEl.setAttribute('aria-label', 'Quantity held');
  costEl.placeholder = '€ / unit'; costEl.setAttribute('aria-label', 'Cost basis per unit');
  document.getElementById('portfolio-add-btn').textContent = '+ Add';
  document.getElementById('portfolio-cancel-btn').style.display = 'none';
  document.getElementById('portfolio-editor-error').style.display = 'none';
}

// Load a holding into the editor in SELL mode: the same fields, relabelled —
// quantity to sell + sale price per unit. Commit records a disposal and draws
// the holding down (see commitSale).
function startPortfolioSell(name) {
  const h = state.holdings[name];
  if (!h) return;
  state.portfolioEditName = null;
  state.portfolioSellName = name;
  const sel = document.getElementById('portfolio-product-select');
  sel.value = name; sel.disabled = true;
  const qtyEl = document.getElementById('portfolio-qty');
  const costEl = document.getElementById('portfolio-cost');
  qtyEl.value = h.quantity;
  qtyEl.placeholder = 'Qty to sell'; qtyEl.setAttribute('aria-label', `Quantity of ${name} to sell`);
  costEl.value = '';
  costEl.placeholder = 'Sale € / unit'; costEl.setAttribute('aria-label', `Sale price per unit for ${name}`);
  document.getElementById('portfolio-add-btn').textContent = '✓ Record sale';
  document.getElementById('portfolio-cancel-btn').style.display = '';
  costEl.focus();
}

// Primary editor action. Sell mode → record a disposal (commitSale). Edit mode →
// override the holding's exact values. Otherwise "buy more" → add the quantity
// and blend cost basis to a weighted average (creating the holding if it's new).
// Auto-saves the affected row.
export function commitHolding() {
  if (state.portfolioSellName) { commitSale(); return; }
  const sel    = document.getElementById('portfolio-product-select');
  const qtyEl  = document.getElementById('portfolio-qty');
  const costEl = document.getElementById('portfolio-cost');
  const errEl  = document.getElementById('portfolio-editor-error');
  const editing = state.portfolioEditName;
  const name = editing || sel.value.trim();
  const qty  = parseFloat(qtyEl.value);
  const cost = parseFloat(costEl.value);
  const errs = [];
  if (!name)                                     errs.push('Pick a product.');
  else if (!editing && !analysisProducts().some(p => p.name === name))
                                                 errs.push('Pick a product from the list.');
  if (isNaN(qty)  || qty  <= 0)  errs.push('Quantity must be a positive number.');
  if (isNaN(cost) || cost < 0)   errs.push('Cost must be a non-negative number.');
  if (errs.length) { errEl.textContent = errs.join(' '); errEl.style.display = 'block'; return; }
  errEl.style.display = 'none';

  if (editing) {
    // Edit-in-place is a correction, not a buy event, so it does NOT append to the
    // purchases log — the ledger records real buys/sells, and holdings stays the
    // source of truth for the current position (the deliberate boundary of the
    // parallel-log model). Only the aggregate is overridden.
    state.holdings[name] = { quantity: qty, costBasis: cost };  // override exact
    exitPortfolioEdit();
  } else {
    const ex = state.holdings[name];
    if (ex) {
      const totalQty = ex.quantity + qty;
      const blended  = totalQty > 0 ? (ex.quantity * ex.costBasis + qty * cost) / totalQty : cost;
      state.holdings[name] = { quantity: totalQty, costBasis: round2(blended) };
    } else {
      state.holdings[name] = { quantity: qty, costBasis: cost };
    }
    // Record the buy as its own ledger event (append-only) — the buy half the
    // blended holding above would otherwise lose.
    const purchase = {
      id: (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'p-' + Date.now() + '-' + Math.random().toString(36).slice(2),
      name, quantity: qty, unitPrice: round2(cost),
      boughtOn: new Date().toISOString().slice(0, 10),
    };
    state.purchases.push(purchase);
    persistPurchase(purchase);
    sel.value = ''; qtyEl.value = ''; costEl.value = '';
  }
  renderPortfolio();
  persistHolding(name);
}

function removeHolding(name) {
  delete state.holdings[name];
  if (state.portfolioEditName === name) exitPortfolioEdit();
  renderPortfolio();
  deleteHoldingRow(name);
}

// ── Auto-save: one row at a time (upsert on change, delete on remove). RLS
// scopes every row to auth.uid(), so this only ever touches the caller's rows.
async function persistHolding(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  const h  = state.holdings[name];
  if (!id || !h) return;
  const { error } = await state.sbClient.from('holdings')
    .upsert({ user_id: state.sbUser.id, product_id: id, quantity: h.quantity, cost_basis: h.costBasis },
            { onConflict: 'user_id,product_id' });
  setStatus('portfolio-status', error ? '✕ Save failed: ' + error.message : '✓ Saved', !!error);
}

async function deleteHoldingRow(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  if (!id) return;
  const { error } = await state.sbClient.from('holdings').delete()
    .eq('user_id', state.sbUser.id).eq('product_id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// ── Sales / disposals (realised P&L) ──
// Record a disposal at the holding's current weighted-average cost basis, then
// draw the holding down (remove it when fully sold). The cost basis of the
// remainder is unchanged — a partial sale doesn't move the weighted average.
function commitSale() {
  const name    = state.portfolioSellName;
  const h       = state.holdings[name];
  const qtyEl   = document.getElementById('portfolio-qty');
  const priceEl = document.getElementById('portfolio-cost');   // repurposed: sale price
  const errEl   = document.getElementById('portfolio-editor-error');
  if (!h) { exitPortfolioEdit(); return; }
  const qty   = parseFloat(qtyEl.value);
  const price = parseFloat(priceEl.value);
  const errs = [];
  if (isNaN(qty) || qty <= 0)        errs.push('Quantity must be a positive number.');
  else if (qty > h.quantity)         errs.push(`You only hold ${h.quantity}.`);
  if (isNaN(price) || price < 0)     errs.push('Sale price must be a non-negative number.');
  if (errs.length) { errEl.textContent = errs.join(' '); errEl.style.display = 'block'; return; }
  errEl.style.display = 'none';

  const sale = {
    id: (self.crypto && crypto.randomUUID) ? crypto.randomUUID() : 's-' + Date.now() + '-' + Math.random().toString(36).slice(2),
    name, quantity: qty, salePrice: round2(price), costBasis: h.costBasis,
    soldOn: new Date().toISOString().slice(0, 10),
  };
  state.sales.push(sale);
  persistSale(sale);

  const remaining = round2(h.quantity - qty);
  if (remaining > 0) { state.holdings[name] = { quantity: remaining, costBasis: h.costBasis }; persistHolding(name); }
  else               { delete state.holdings[name]; deleteHoldingRow(name); }

  exitPortfolioEdit();
  renderPortfolio();
}

export function removeSale(id) {
  const i = state.sales.findIndex(s => s.id === id);
  if (i < 0) return;
  state.sales.splice(i, 1);
  renderPortfolio();
  deleteSaleRow(id);
}

async function persistSale(sale) {
  if (!state.sbUser) return;
  const pid = state.sbProductIds[sale.name];
  if (!pid) return;
  const { error } = await state.sbClient.from('sales').insert({
    id: sale.id, user_id: state.sbUser.id, product_id: pid,
    quantity: sale.quantity, sale_price: sale.salePrice, cost_basis: sale.costBasis, sold_on: sale.soldOn,
  });
  setStatus('portfolio-status', error ? '✕ Sale save failed: ' + error.message : '✓ Sale recorded', !!error);
}

async function deleteSaleRow(id) {
  if (!state.sbUser) return;
  const { error } = await state.sbClient.from('sales').delete().eq('user_id', state.sbUser.id).eq('id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// The holdings editor. Wired once at start-up (app.js).
export function wireHoldings() {
  document.getElementById('portfolio-add-btn').addEventListener('click', commitHolding);
  document.getElementById('portfolio-cancel-btn').addEventListener('click', exitPortfolioEdit);
}
