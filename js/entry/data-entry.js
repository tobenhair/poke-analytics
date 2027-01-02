// Data Entry (admin): the price / set-value grid with its advisory strips,
// prefill and bulk paste, staleness, and the .xlsx export. The buffers it edits
// (entryData, productUrls, …) live in core/state.js.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { formatISO, setStatus } from '../app.js';
import { fmt, typeBadge } from '../core/format.js';
import { state } from '../core/state.js';
import { boostersFromType, snapshotGaps, typeOutliers } from '../../metrics.js';

// Parse the Data Entry promo cell (a comma/space-separated list) into a de-duped
// array of positive integer idProducts. Mirrors normPromoIds() in
// scripts/cardmarket-lib.mjs (the Node module can't be imported into the browser).
function parsePromoIds(raw) {
  const out = [];
  String(raw ?? '').split(/[,\s]+/).forEach(tok => {
    const n = parseInt(tok, 10);
    if (Number.isInteger(n) && n > 0 && !out.includes(n)) out.push(n);
  });
  return out;
}

// The promo cell's display value for a product — its buffered ids joined for the
// text input (empty string when none).
function promoIdsField(name) {
  const v = state.productPromoCmIds[name];
  return Array.isArray(v) ? v.join(', ') : '';
}

export function todayLabel() {
  return formatISO(new Date());
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function getLastHistSnapshot(name) {
  const h = state.historicalData[name];
  if (!h) return { price: null, setVal: null };
  const prices = h.price.filter(v => v != null);
  const svs    = h.setVal.filter(v => v != null);
  return {
    price:  prices.length ? prices[prices.length - 1] : null,
    setVal: svs.length   ? svs[svs.length - 1]       : null,
  };
}

// Newest snapshot date in the data. histDates are ISO (YYYY-MM-DD), so a
// lexicographic max is chronological.
function latestSnapshotDate() {
  if (!state.histDates.length) return null;
  return state.histDates.reduce((a, b) => (b > a ? b : a));
}

// The data is entered by hand on a monthly cadence, so flag when the newest
// snapshot is stale — the header date is the product's honesty about freshness.
const STALE_DAYS = 30; // ~1 month

export function updateLastUpdated() {
  const dateEl = document.getElementById('last-update-date');
  const wrapEl = document.getElementById('last-update-wrap');
  const noteEl = document.getElementById('last-update-stale');
  if (!dateEl || !wrapEl || !noteEl) return;

  const iso = latestSnapshotDate();
  if (!iso) {
    dateEl.textContent = '—';
    wrapEl.classList.remove('stale');
    noteEl.textContent = '';
    return;
  }

  const d = new Date(iso);
  dateEl.textContent = d.toLocaleDateString('en-SE', { year: 'numeric', month: 'long', day: 'numeric' });

  const days  = Math.floor((Date.now() - d.getTime()) / 86400000);
  const stale = days > STALE_DAYS;
  wrapEl.classList.toggle('stale', stale);
  noteEl.textContent = stale ? `⚠ ${days} days old` : '';
}

export function initEntryTab() {
  // Set date display
  const label = todayLabel();
  document.getElementById('entry-date-text').textContent = 'Today: ' + label;

  // Set default snapshot label
  const snapInput = document.getElementById('snapshot-label');
  if (!snapInput.value) snapInput.value = label;

  // Set default release date on add form
  const relInput = document.getElementById('new-product-release');
  if (!relInput.value) relInput.value = todayISO();

  renderEntryTable();
}

// A monthly move larger than this vs the last snapshot is worth a second look
// before it becomes a wrong buy/sell signal — a nudge to confirm, not a block.
const ENTRY_DELTA_WARN = 0.30; // 30%

// Signed fractional change of a candidate value vs the product's last snapshot
// for that field, or null when there's no usable baseline to compare against.
function entryDeltaPct(name, field, val) {
  if (val == null || isNaN(val) || val < 0) return null;
  const last = getLastHistSnapshot(name);
  const base = field === 'price' ? last.price : last.setVal;
  if (base == null || base <= 0) return null;
  return (val - base) / base;
}

// A swing this large vs the last snapshot almost certainly isn't a real monthly
// move — it's a fat-finger or a stray-scroll (the 0.01 bug). Unlike the 30%
// inline nudge, this one interrupts the save with an explicit confirm.
const ENTRY_DELTA_BLOCK = 0.80; // 80%

// Scan the pending entries for implausible values and, if any, make the user
// confirm before they reach the DB. Catches both huge deltas vs the last
// snapshot and a suspiciously tiny price with no baseline to compare against.
// Returns true to proceed, false to abort the save/export.
export function confirmSuspiciousEntries(action) {
  const suspicious = [];
  Object.entries(state.entryData).forEach(([name, d]) => {
    ['price', 'setVal'].forEach(field => {
      const val = d[field];
      if (val == null || isNaN(val) || val < 0) return;
      const last = getLastHistSnapshot(name);
      const base = field === 'price' ? last.price : last.setVal;
      const label = field === 'price' ? 'price' : 'set value';
      const pct = entryDeltaPct(name, field, val);
      if (pct != null && Math.abs(pct) >= ENTRY_DELTA_BLOCK) {
        suspicious.push(`• ${name} — ${label} ${base} → ${val} (${pct > 0 ? '+' : '−'}${Math.round(Math.abs(pct) * 100)}%)`);
      } else if (pct == null && field === 'price' && val > 0 && val < 1) {
        // No baseline, but a sub-€1 box/ETB/bundle price is implausible.
        suspicious.push(`• ${name} — ${label} ${val} (implausibly low)`);
      }
    });
  });
  if (!suspicious.length) return true;
  return confirm(
    `${suspicious.length} entered value(s) look implausible — a likely fat-finger or stray scroll:\n\n` +
    suspicious.join('\n') +
    `\n\n${action} anyway?`
  );
}

// Reflect the delta warning on one entry input and its sibling note. A large
// swing gets a gold caution (not the red error state) — the value may be right,
// it just deserves a glance.
function applyEntryDeltaWarning(input) {
  const note = input.parentElement.querySelector('.entry-delta');
  const raw  = input.value !== '' ? parseFloat(input.value) : null;
  const pct  = entryDeltaPct(input.dataset.product, input.dataset.field, raw);
  const over = pct != null && Math.abs(pct) >= ENTRY_DELTA_WARN && !input.classList.contains('error');
  input.classList.toggle('warn', over);
  if (note) {
    note.textContent = over
      ? `${pct > 0 ? '▲' : '▼'} ${pct > 0 ? '+' : '−'}${Math.round(Math.abs(pct) * 100)}% vs last`
      : '';
  }
}

// Data-quality warnings above the entry table: silently skipped months in the
// snapshot cadence, and products whose SV/Booster is far off their set
// siblings (a likely wrong Type). Advisory only — the math lives in metrics.js
// (snapshotGaps/typeOutliers) and is mirrored in the workbook validator.
function renderEntryQuality() {
  const box = document.getElementById('entry-quality');
  if (!box) return;
  const lines = [];
  snapshotGaps(state.histDates).forEach(g => {
    lines.push(`⚠ ${g.days} days between snapshots ${g.from} → ${g.to} — a month may have been skipped`);
  });
  typeOutliers(state.products).forEach(o => {
    lines.push(`⚠ ${o.name}: SV/Booster ${fmt(o.svPerBooster, 1)}× vs ${fmt(o.peerMedian, 1)}× for its set — check its Type (${o.type})`);
  });
  // Thin-liquidity prices that aren't already under manual control (price-locked):
  // the automated price diverges from the market average, so it wants a look.
  const thin = state.products.filter(p => state.productPriceRef[p.name]?.lowLiq && !state.productLocked[p.name]).map(p => p.name);
  if (thin.length) {
    lines.push(`⚠ ${thin.length} thin-liquidity price${thin.length > 1 ? 's' : ''} (trend far from the market average) — review, and lock a manual price if the automated one looks wrong: ${thin.join(', ')}`);
  }
  box.innerHTML = lines.map(l => `<div class="q-line">${l}</div>`).join('');
  box.classList.toggle('has-warnings', lines.length > 0);
}

export function renderEntryTable() {
  renderEntryQuality();
  const tbody = document.getElementById('entry-tbody');
  tbody.innerHTML = '';

  // Combine existing products + pending new ones
  const allProducts = [
    ...state.products,
    ...state.pendingProducts.filter(p => !state.products.find(ep => ep.name === p.name))
  ];

  allProducts.forEach(p => {
    const last = getLastHistSnapshot(p.name);
    const saved = state.entryData[p.name] || {};

    const url = state.productUrls[p.name] || '';
    const isPending = !!state.pendingProducts.find(pp => pp.name === p.name);
    const locked = !!state.productLocked[p.name];
    const ref = state.productPriceRef[p.name];
    // Thin-liquidity note: the automated price (trend, shown as Last Price) is
    // unreliable when it diverges from the average. Show the spread so the admin
    // can judge and, if needed, lock a manual price.
    const thinNote = (ref && ref.lowLiq)
      ? `<div class="entry-thin"><span class="thin-flag" role="img" aria-label="Thin liquidity: the automated price may be unreliable">⚠ thin</span>${
          ref.avg != null ? ` · avg €${ref.avg.toLocaleString('de-DE')}` : ''}${
          ref.low != null ? ` · low €${ref.low.toLocaleString('de-DE')}` : ''}</div>`
      : '';
    const tr = document.createElement('tr');
    if (locked) tr.classList.add('row-locked');
    tr.innerHTML = `
      <td style="width:60px; text-align:center;" class="url-cell" data-product="${p.name}">
        ${url
          ? `<div style="display:flex; align-items:center; justify-content:center; gap:8px; line-height:1;">
              <a href="${url}" target="_blank" rel="noopener noreferrer"
                title="Open link in new tab&#10;${url}"
                class="url-link-btn"
                style="color:var(--accent3); font-size: var(--display-xs); text-decoration:none; line-height:1; cursor:pointer;"><svg class="icon" aria-hidden="true"><use href="#i-link"/></svg></a>
              <button class="url-edit-btn" type="button" data-product="${p.name}"
                title="Edit link" aria-label="Edit the Cardmarket link for ${p.name}"
                style="background:none; border:none; color:var(--muted); font-size: var(--text-md);
                       cursor:pointer; line-height:1; padding:2px; border-radius:4px; transition:color 0.15s;"><svg class="icon" aria-hidden="true"><use href="#i-entry"/></svg></button>
            </div>`
          : `<button class="url-edit-btn" type="button" data-product="${p.name}"
              title="Add Cardmarket link" aria-label="Add a Cardmarket link for ${p.name}"
              style="background:none; border:none; color:var(--muted); font-size: var(--text-md);
                     cursor:pointer; font-family:'DM Mono',monospace; padding:2px 4px;
                     border-radius:4px; transition:color 0.15s;">+ link</button>`}
      </td>
      <td style="width:90px;">
        <input class="entry-input cmid-input" type="number" min="0" step="1" placeholder="id"
          aria-label="${p.name} — Cardmarket product ID"
          data-product="${p.name}"
          value="${state.productCmIds[p.name] != null ? state.productCmIds[p.name] : ''}">
      </td>
      <td style="width:90px;">
        <input class="entry-input expid-input" type="number" min="0" step="1" placeholder="exp"
          aria-label="${p.name} — Cardmarket expansion ID"
          data-product="${p.name}"
          value="${state.productExpIds[p.name] != null ? state.productExpIds[p.name] : ''}">
      </td>
      <td style="width:90px;">
        <input class="entry-input promo-input" type="text" placeholder="id, id…"
          aria-label="${p.name} — promo card Cardmarket product ID(s), comma-separated (fetched daily, combined value excluded from pack value)"
          data-product="${p.name}"
          value="${promoIdsField(p.name)}">
      </td>
      <td class="entry-product-name" title="${p.name}">${p.name}</td>
      <td>${typeBadge(p.type)}</td>
      <td style="width:70px;">
        <input class="entry-input packs-input" type="number" min="1" step="1" placeholder="${boostersFromType(p.type) ?? ''}"
          aria-label="${p.name} — packs per unit (overrides the type default)"
          data-product="${p.name}"
          value="${state.productPacks[p.name] != null ? state.productPacks[p.name] : ''}">
      </td>
      <td class="entry-last-price">${last.price != null ? '€' + last.price.toLocaleString('de-DE') : '—'}${thinNote}</td>
      <td class="entry-last-price">${last.setVal != null ? '€' + last.setVal.toLocaleString('de-DE') : '—'}</td>
      <td>
        <input class="entry-input ${saved.price != null ? 'filled' : ''}"
          type="number" min="0" step="0.01" placeholder="price"
          aria-label="${p.name} — new price"
          data-product="${p.name}" data-field="price"
          value="${saved.price != null ? saved.price : ''}">
        <div class="entry-delta"></div>
      </td>
      <td>
        <input class="entry-input ${saved.setVal != null ? 'filled' : ''}"
          type="number" min="0" step="0.01" placeholder="set value"
          aria-label="${p.name} — new set value"
          data-product="${p.name}" data-field="setVal"
          value="${saved.setVal != null ? saved.setVal : ''}">
        <div class="entry-delta"></div>
      </td>
      <td>
        ${isPending
          ? `<button class="remove-row-btn" type="button" data-product="${p.name}" title="Remove new product" aria-label="Remove the new product ${p.name}">✕</button>`
          : `<button class="lock-btn${locked ? ' is-locked' : ''}" type="button" data-product="${p.name}"
              aria-pressed="${locked}"
              title="${locked ? 'Price locked — the daily job won’t overwrite it; enter it by hand' : 'Lock this price — set it manually, and the daily job won’t overwrite it'}"
              aria-label="${locked ? p.name + ' — price locked (manual); click to unlock' : p.name + ' — lock price for manual entry'}">
              <svg class="icon" aria-hidden="true"><use href="#i-lock"/></svg></button>`}
      </td>
    `;
    tbody.appendChild(tr);
  });

  // Wire up input events (price / set value cells carry data-field; the CM ID
  // cell is handled separately below).
  tbody.querySelectorAll('.entry-input[data-field]').forEach(input => {
    input.addEventListener('input', e => {
      const name  = e.target.dataset.product;
      const field = e.target.dataset.field;
      const val   = e.target.value !== '' ? parseFloat(e.target.value) : null;
      if (!state.entryData[name]) state.entryData[name] = {};
      state.entryData[name][field] = val;
      e.target.classList.toggle('filled', val != null && val >= 0);
      e.target.classList.toggle('error', e.target.value !== '' && (isNaN(val) || val < 0));
      applyEntryDeltaWarning(e.target);
      updateEntryProgress();
    });
    // Enter moves down the same column, so a whole column can be typed without
    // reaching for the mouse (Shift+Enter goes back up).
    input.addEventListener('keydown', e => {
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const col  = [...tbody.querySelectorAll(`.entry-input[data-field="${e.target.dataset.field}"]`)];
      const next = col[col.indexOf(e.target) + (e.shiftKey ? -1 : 1)];
      if (next) { next.focus(); next.select(); }
    });
    // Paste a copied column (e.g. from a spreadsheet) to fill straight down from
    // this cell. A single value falls through to the normal paste.
    input.addEventListener('paste', e => bulkPasteColumn(e, input, tbody));
    // Reflect the warning for any value already present (e.g. loaded from cloud).
    applyEntryDeltaWarning(input);
  });

  // Cardmarket product ID cell — edits the productCmIds map (saved to cloud with
  // the rest of Data Entry). Integer id or blank.
  tbody.querySelectorAll('.cmid-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const raw = e.target.value.trim();
      if (raw === '') delete state.productCmIds[name];
      else state.productCmIds[name] = parseInt(raw, 10);
    });
  });

  // Cardmarket expansion ID cell — edits the productExpIds map. Integer id or blank.
  tbody.querySelectorAll('.expid-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const raw = e.target.value.trim();
      if (raw === '') delete state.productExpIds[name];
      else state.productExpIds[name] = parseInt(raw, 10);
    });
  });

  // Packs cell — edits the productPacks map (saved to products.packs). A positive
  // integer overrides the type's default booster count (variable-pack COLLECTION);
  // blank = use the type default. Applied on Save to cloud, then re-derived.
  tbody.querySelectorAll('.packs-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const raw = e.target.value.trim();
      if (raw === '') delete state.productPacks[name];
      else state.productPacks[name] = parseInt(raw, 10);
    });
  });

  // Promo CM ID cell — edits the productPromoCmIds map (saved to
  // products.cardmarket_promo_product_ids). A comma-separated list of integer
  // idProducts, or blank (= no promo). The daily job fetches each card's avg30
  // and stores their SUM in snapshots.promo_value.
  tbody.querySelectorAll('.promo-input').forEach(input => {
    input.addEventListener('input', e => {
      const name = e.target.dataset.product;
      const ids = parsePromoIds(e.target.value);
      if (ids.length) state.productPromoCmIds[name] = ids;
      else delete state.productPromoCmIds[name];
    });
  });

  // Price-lock toggle — when locked, the daily job leaves this product's price
  // to the admin's manual entry. Buffered like the rest of Data Entry; the change
  // is applied on Save to cloud.
  tbody.querySelectorAll('.lock-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      const name = e.currentTarget.dataset.product;
      if (state.productLocked[name]) delete state.productLocked[name];
      else state.productLocked[name] = true;
      setStatus('entry-status', `${state.productLocked[name] ? '🔒 Locked' : '🔓 Unlocked'} ${name} — Save to cloud to apply`, false);
      renderEntryTable();
    });
  });

  // Wire up URL edit buttons ("+ link" and the ✎ edit affordance).
  // The 🔗 itself is a plain anchor so it navigates to the product page.
  tbody.querySelectorAll('.url-edit-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      e.preventDefault();
      const name = btn.dataset.product;
      openUrlEditor(name);
    });
  });

  // Wire up remove buttons
  tbody.querySelectorAll('.remove-row-btn').forEach(btn => {
    btn.addEventListener('click', e => {
      const name = e.target.dataset.product;
      state.pendingProducts = state.pendingProducts.filter(p => p.name !== name);
      delete state.entryData[name];
      renderEntryTable();
    });
  });

  updateEntryProgress();
}

function openUrlEditor(productName) {
  const cell = document.querySelector(`.url-cell[data-product="${CSS.escape(productName)}"]`);
  if (!cell) return;
  // Don't double-open
  if (cell.querySelector('.url-inline-input')) return;

  const current = state.productUrls[productName] || '';
  cell.innerHTML = `
    <div style="display:flex; align-items:center; gap:4px; min-width:220px;">
      <input class="entry-input url-inline-input" type="url" aria-label="Cardmarket URL"
        value="${current}"
        placeholder="https://www.cardmarket.com/..."
        style="font-size: var(--text-sm); padding:4px 6px; min-width:0; flex:1;">
      <button class="url-save-btn" title="Save"
        style="background:var(--accent); border:none; border-radius:4px;
               color:#000; font-size: var(--text-md); padding:4px 8px; cursor:pointer;
               font-family:'DM Mono',monospace; white-space:nowrap;">✓</button>
      <button class="url-cancel-btn" title="Cancel"
        style="background:none; border:1px solid var(--border); border-radius:4px;
               color:var(--muted); font-size: var(--text-md); padding:4px 6px; cursor:pointer;">✕</button>
    </div>
  `;

  const input = cell.querySelector('.url-inline-input');
  input.focus();
  input.select();

  const save = () => {
    const val = input.value.trim();
    if (val) state.productUrls[productName] = val;
    else delete state.productUrls[productName];
    renderEntryTable();
  };

  cell.querySelector('.url-save-btn').addEventListener('click', save);
  cell.querySelector('.url-cancel-btn').addEventListener('click', () => renderEntryTable());
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter')  save();
    if (e.key === 'Escape') renderEntryTable();
  });
}

// Products still missing a New Price and/or New Set Value this session — the
// basis for both the progress badge and the "did I fill everything?" check.
function entryAllProducts() {
  return [
    ...state.products,
    ...state.pendingProducts.filter(p => !state.products.find(ep => ep.name === p.name))
  ];
}

function entryMissingCount() {
  return entryAllProducts().filter(p => {
    const d = state.entryData[p.name];
    return !(d && d.price != null && d.setVal != null);
  }).length;
}

function updateEntryProgress() {
  const total   = entryAllProducts().length;
  const filled  = total - entryMissingCount();
  const el = document.getElementById('entry-progress');
  el.classList.toggle('incomplete', filled < total);
  el.innerHTML = filled === total && total > 0
    ? `✓ all <span>${total}</span> filled`
    : `<span>${filled}</span> / ${total} filled`;
  const nextBtn = document.getElementById('entry-next-empty-btn');
  if (nextBtn) nextBtn.disabled = filled === total;
}

// Fill every empty New Price / New Set Value with the product's last snapshot
// value, so the monthly pass becomes "edit what moved" instead of retyping the
// whole board. Existing entries are left as-is.
export function prefillFromLast() {
  entryAllProducts().forEach(p => {
    const last = getLastHistSnapshot(p.name);
    const d = state.entryData[p.name] || (state.entryData[p.name] = {});
    if (d.price  == null && last.price  != null) d.price  = last.price;
    if (d.setVal == null && last.setVal != null) d.setVal = last.setVal;
  });
  renderEntryTable();
  setStatus('analysis-status', '⤵ Pre-filled empty cells with last month’s values — edit what changed', false);
}

// Focus the first entry input (top-to-bottom, price then set value) whose
// product still has a gap, and scroll it into view.
export function focusNextEmpty() {
  const tbody = document.getElementById('entry-tbody');
  const rows  = [...tbody.querySelectorAll('tr')];
  for (const tr of rows) {
    const inputs = [...tr.querySelectorAll('.entry-input')];
    const gap = inputs.find(i => i.value === '');
    if (gap) {
      gap.scrollIntoView({ block: 'center', behavior: 'smooth' });
      gap.focus();
      return;
    }
  }
}

// Parse one pasted cell into a number, tolerating currency symbols and both
// European (1.234,56) and US (1,234.56) thousands/decimal conventions.
function parseEntryNumber(raw) {
  let s = String(raw).replace(/[^0-9.,-]/g, '');
  if (!s) return null;
  const hasDot = s.includes('.'), hasComma = s.includes(',');
  if (hasDot && hasComma) {
    s = s.lastIndexOf(',') > s.lastIndexOf('.')
      ? s.replace(/\./g, '').replace(',', '.')   // 1.234,56 → 1234.56
      : s.replace(/,/g, '');                        // 1,234.56 → 1234.56
  } else if (hasComma) {
    s = s.replace(',', '.');                        // 89,90 → 89.90
  }
  const n = parseFloat(s);
  return isNaN(n) || n < 0 ? null : n;
}

// Paste a copied column of values straight down from the focused cell. Only
// kicks in for multi-value pastes; a single value uses the browser default.
function bulkPasteColumn(e, input, tbody) {
  const text = (e.clipboardData || window.clipboardData).getData('text');
  const cells = text.split(/[\r\n\t]+/).map(s => s.trim()).filter(s => s !== '');
  if (cells.length <= 1) return; // single value → normal paste
  e.preventDefault();
  const field = input.dataset.field;
  const col = [...tbody.querySelectorAll(`.entry-input[data-field="${field}"]`)];
  const start = col.indexOf(input);
  let n = 0;
  cells.forEach((cell, i) => {
    const target = col[start + i];
    if (!target) return;
    const val = parseEntryNumber(cell);
    if (val == null) return;
    const name = target.dataset.product;
    (state.entryData[name] || (state.entryData[name] = {}))[field] = val;
    n++;
  });
  renderEntryTable();
  setStatus('analysis-status', `Pasted ${n} value(s) into the ${field === 'price' ? 'New Price' : 'New Set Value'} column`, false);
}

// A last "did I fill everything?" gate before a write action. Returns false to
// abort when the user backs out of an incomplete export/save.
export function confirmIfIncomplete(action) {
  const missing = entryMissingCount();
  if (missing === 0) return true;
  return confirm(`${missing} product(s) still have no New Price / New Set Value this month.\n\n${action} anyway?`);
}

export function exportXlsx() {
  const snapLabel = document.getElementById('snapshot-label').value.trim() || todayLabel();

  // ── Build Summary sheet rows ──
  // Existing products + newly added pending ones
  const allExistingProducts = [...state.products];
  const newOnes = state.pendingProducts.filter(p => !allExistingProducts.find(ep => ep.name === p.name));

  // Packs (per-product booster-count override; blank = use the type default).
  // Prefer the edited Data Entry buffer, else the product's own value.
  const packOf = p => state.productPacks[p.name] != null ? state.productPacks[p.name]
                    : (p.packs != null ? p.packs : '');
  const summaryRows = [
    ['Product', 'Type', 'Release Date', 'Packs'],
    ...allExistingProducts.map(p => [p.name, p.type, p.release, packOf(p)]),
    ...newOnes.map(p => [p.name, p.type, p.release, packOf(p)]),
  ];

  // ── Build Historical Data sheet rows ──
  // Promo Value (€) is a per-snapshot column now (the promo card's own moving
  // value, fetched daily); export whatever the loaded history carries.
  const histRows = [['Product', 'Snapshot Date', 'Price (€)', 'Set Value (€)', 'Promo Value (€)']];

  // Collect all products in order
  const allProductNames = [
    ...allExistingProducts.map(p => p.name),
    ...newOnes.map(p => p.name)
  ];

  allProductNames.forEach(name => {
    const h = state.historicalData[name];
    if (h) {
      // Write existing snapshots
      state.histDates.forEach((date, i) => {
        const price = h.price[i];
        const sv    = h.setVal[i];
        const promo = h.promo ? h.promo[i] : null;
        if (price != null || sv != null || promo != null) {
          histRows.push([name, date, price ?? '', sv ?? '', promo ?? '']);
        }
      });
    }
    // Append this month's new entry if filled (promo is fetched, not entered).
    const entry = state.entryData[name];
    if (entry && (entry.price != null || entry.setVal != null)) {
      histRows.push([name, snapLabel, entry.price ?? '', entry.setVal ?? '', '']);
    }
  });

  // ── Write to XLSX using SheetJS ──
  const wb = XLSX.utils.book_new();

  const wsSummary = XLSX.utils.aoa_to_sheet(summaryRows);
  wsSummary['!cols'] = [{wch:36},{wch:10},{wch:14},{wch:7}];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  const wsHist = XLSX.utils.aoa_to_sheet(histRows);
  wsHist['!cols'] = [{wch:36},{wch:14},{wch:12},{wch:14},{wch:14}];
  XLSX.utils.book_append_sheet(wb, wsHist, 'Historical Data');

  // ── Build Links sheet ──
  const linkRows = [['Product', 'URL']];
  Object.entries(state.productUrls).forEach(([name, url]) => {
    if (url) linkRows.push([name, url]);
  });
  if (linkRows.length > 1) {
    const wsLinks = XLSX.utils.aoa_to_sheet(linkRows);
    wsLinks['!cols'] = [{wch:36},{wch:60}];
    XLSX.utils.book_append_sheet(wb, wsLinks, 'Links');
  }

  // Download
  const date = new Date().toISOString().slice(0,10);
  XLSX.writeFile(wb, `pokemon_analytics_${date}.xlsx`);
}

// Add a new product to the pending list (saved with the rest of Data Entry).
function addProduct() {
  const name    = document.getElementById('new-product-name').value.trim();
  const type    = document.getElementById('new-product-type').value;
  const release = document.getElementById('new-product-release').value;
  const price   = parseFloat(document.getElementById('new-product-price').value);
  const sv      = parseFloat(document.getElementById('new-product-sv').value);
  const packsRaw = document.getElementById('new-product-packs').value.trim();
  const packs    = packsRaw === '' ? null : parseInt(packsRaw, 10);
  const errEl   = document.getElementById('add-product-error');

  // Validate
  const errs = [];
  if (!name)                           errs.push('Product name is required.');
  if (state.products.find(p => p.name === name) || state.pendingProducts.find(p => p.name === name))
                                        errs.push('A product with this name already exists.');
  if (!release)                        errs.push('Release date is required.');
  if (isNaN(price) || price <= 0)      errs.push('Price must be a positive number.');
  if (isNaN(sv)    || sv < 0)          errs.push('Set Value must be a non-negative number.');
  if (packsRaw !== '' && (!Number.isInteger(packs) || packs < 1))
                                        errs.push('Packs must be a whole number ≥ 1.');
  // A COLLECTION has no fixed pack count, so it needs one entered.
  if (type === 'COLLECTION' && packs == null)
                                        errs.push('A COLLECTION needs a pack count (Packs).');

  if (errs.length) {
    errEl.textContent = errs.join(' ');
    errEl.style.display = 'block';
    return;
  }
  errEl.style.display = 'none';

  // Add to pending
  state.pendingProducts.push({ name, type, release, ...(packs != null ? { packs } : {}) });
  if (packs != null) state.productPacks[name] = packs;

  // Pre-fill entry data with the initial price/sv
  state.entryData[name] = { price, setVal: sv };

  // Store URL if provided
  const urlVal = document.getElementById('new-product-url').value.trim();
  if (urlVal) state.productUrls[name] = urlVal;

  // Store Cardmarket product id if provided
  const cmidVal = document.getElementById('new-product-cmid').value.trim();
  if (cmidVal) state.productCmIds[name] = parseInt(cmidVal, 10);

  // Store Cardmarket expansion id if provided
  const expidVal = document.getElementById('new-product-expid').value.trim();
  if (expidVal) state.productExpIds[name] = parseInt(expidVal, 10);

  // Clear form
  document.getElementById('new-product-name').value  = '';
  document.getElementById('new-product-price').value = '';
  document.getElementById('new-product-sv').value    = '';
  document.getElementById('new-product-url').value   = '';
  document.getElementById('new-product-cmid').value  = '';
  document.getElementById('new-product-expid').value = '';
  document.getElementById('new-product-packs').value = '';

  renderEntryTable();
}

// Wired once at start-up (app.js).
export function wireDataEntry() {
  // Guard: a focused <input type="number"> steps its value on mouse-wheel scroll
  // (and would fire 'input', writing to entryData). Scrolling the page with the
  // cursor over a focused price cell once silently set it to 0.01 — one step from
  // empty — and that reached the DB. Blur on wheel so scrolling never edits a
  // number field; the value is only ever changed by typing or paste. One global
  // capture-phase listener covers every number input (entry, alerts, portfolio).
  document.addEventListener('wheel', e => {
    const el = e.target;
    if (el instanceof HTMLInputElement && el.type === 'number' && document.activeElement === el) {
      e.preventDefault(); // stop this tick from stepping the value…
      el.blur();          // …and drop focus so further scrolling is safe
    }
  }, { passive: false });

  document.getElementById('add-product-btn').addEventListener('click', addProduct);

  // Data Entry quick-tools (static markup, wired once).
  document.getElementById('entry-prefill-btn').addEventListener('click', prefillFromLast);
  document.getElementById('entry-next-empty-btn').addEventListener('click', focusNextEmpty);

  // ── Export .xlsx ─────────────────────────────────────────────
  document.getElementById('export-xlsx-btn').addEventListener('click', () => {
    if (confirmSuspiciousEntries('Export') && confirmIfIncomplete('Export')) exportXlsx();
  });
}
