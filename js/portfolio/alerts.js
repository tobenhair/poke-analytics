// Price Alerts (signed-in): fixed € and %-under-fair buy targets, their
// triggered state, the board's bell flag, and the auto-saved rows.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { analysisProducts, setStatus } from '../app.js';
import { updateTable } from '../analysis/board.js';
import { money, typeBadge } from '../core/format.js';
import { state } from '../core/state.js';
import { fairAlertTarget } from '../../metrics.js';

// `alerts` (product name → { type:'fixed'|'fair', target €|null, pct %|null })
// is the user's private watchlist. A FIXED alert triggers when the latest price
// is at/below its € target; a FAIR alert triggers when the price is at least
// `pct`% below the product's live fair price — which recomputes automatically as
// the age fit moves, something a fixed target can't do. "newly crossed" means
// the previous snapshot was still above the threshold. All derived here.
export function alertEntry(name) {
  const a = state.alerts[name];
  if (a == null) return null;
  // Back-compat: a bare number is a legacy fixed € target.
  return typeof a === 'number' ? { type: 'fixed', target: a, pct: null } : a;
}

// The effective € buy-below threshold for either alert type, or null if it
// can't be computed yet (a fair alert on a product with no fair price).
function alertTarget(name) {
  const a = alertEntry(name);
  if (!a) return null;
  if (a.type === 'fair') {
    const p = state.products.find(pp => pp.name === name);
    return p ? fairAlertTarget(p.fairPrice, a.pct) : null;
  }
  return a.target;
}

export function alertState(name) {
  const a = alertEntry(name);
  if (!a) return null;
  const target = alertTarget(name);
  const p = state.products.find(pp => pp.name === name);
  const price = p && p.price != null ? p.price : null;
  const hist = state.historicalData[name];
  const past = hist ? hist.price.filter(v => v != null) : [];
  const prev = past.length >= 2 ? past[past.length - 2] : null;
  const triggered    = target != null && price != null && price <= target;
  const newlyCrossed = triggered && prev != null && prev > target;
  return { type: a.type, pct: a.pct, target, price, triggered, newlyCrossed };
}

function triggeredAlertCount() {
  return Object.keys(state.alerts).filter(n => alertState(n)?.triggered).length;
}

// Bell for the All Products board: gold when a target was just crossed, muted
// when the price is still at/below target. Empty when no alert is triggered.
export function alertFlag(name) {
  const s = alertState(name);
  if (!s || !s.triggered) return '';
  const color = s.newlyCrossed ? 'var(--accent)' : 'var(--muted)';
  const kind = s.type === 'fair' ? ` (≥${s.pct}% below fair)` : '';
  const title = `Alert: ${money(s.price)} ≤ target ${money(s.target)}${kind}${s.newlyCrossed ? ' (just crossed)' : ''}`;
  return `<span class="buy-flag" role="img" aria-label="${title}" style="color:${color}" title="${title}"><svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg></span>`;
}

// Fill the alert product picker's typeahead datalist (same pattern as the
// Holdings editor). Alerts are for buyable sealed products; loose packs are
// reference-only. The <input> keeps whatever the user typed.
function populateAlertSelect() {
  const list = document.getElementById('alert-product-options');
  if (!list) return;
  list.innerHTML = '';
  analysisProducts().forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.name;
    list.appendChild(opt);
  });
}

export function renderAlerts() {
  const tbody = document.getElementById('alerts-tbody');
  const badge = document.getElementById('alerts-badge');
  if (!tbody) return;
  populateAlertSelect();

  const names = Object.keys(state.alerts).sort((a, b) => {
    // Triggered first, then by how far below target (deepest discount on top).
    const sa = alertState(a), sb = alertState(b);
    if (sa.triggered !== sb.triggered) return sa.triggered ? -1 : 1;
    return (a.localeCompare(b));
  });

  const nTrig = triggeredAlertCount();
  if (badge) {
    badge.textContent = names.length
      ? (nTrig ? `${nTrig} triggered` : 'none triggered')
      : 'no alerts';
    badge.style.color = nTrig ? 'var(--accent)' : 'var(--muted)';
  }

  tbody.innerHTML = names.length ? names.map(name => {
    const s = alertState(name);
    const p = state.products.find(pp => pp.name === name);
    const type = p ? p.type : null;
    const status = s.triggered
      ? `<span style="color:var(--accent)"><svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg> ${s.newlyCrossed ? 'just hit' : 'at/below'}</span>`
      : `<span style="color:var(--muted)">watching</span>`;
    const targetLabel = s.type === 'fair'
      ? `≥${s.pct}% below fair${s.target != null ? `<span style="color:var(--muted)"> · ${money(s.target)}</span>` : `<span style="color:var(--muted)"> · —</span>`}`
      : (s.target != null ? money(s.target) : '—');
    return `
      <tr>
        <td class="product-name" title="${name}">${name}</td>
        <td>${typeBadge(type)}</td>
        <td class="num">${s.price != null ? money(s.price) : '—'}</td>
        <td class="num">${targetLabel}</td>
        <td>${status}</td>
        <td style="text-align:center"><button class="portfolio-remove-btn" data-alert="${name}" title="Remove alert">✕</button></td>
      </tr>`;
  }).join('')
    : `<tr><td colspan="6"><div class="portfolio-empty">No alerts yet — pick a product and set a fixed € or fair-price target.</div></td></tr>`;

  tbody.querySelectorAll('.portfolio-remove-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const name = btn.dataset.alert;
      delete state.alerts[name];
      renderAlerts();
      updateTable();       // refresh the board's alert flags
      deleteAlertRow(name); // auto-save
    });
  });
}

// Add or update an alert (fixed € target or % below fair price); auto-saves.
export function addOrUpdateAlert() {
  const sel    = document.getElementById('alert-product-select');
  const typeEl = document.getElementById('alert-type');
  const targetEl = document.getElementById('alert-target');
  const errEl  = document.getElementById('alert-editor-error');
  const name   = sel.value.trim();
  const type   = typeEl.value === 'fair' ? 'fair' : 'fixed';
  const val    = parseFloat(targetEl.value);
  const errs = [];
  if (!name) errs.push('Pick a product.');
  else if (!analysisProducts().some(p => p.name === name)) errs.push('Pick a product from the list.');
  if (type === 'fixed') {
    if (isNaN(val) || val < 0) errs.push('Buy-below € must be a non-negative number.');
  } else {
    if (isNaN(val) || val <= 0 || val > 90) errs.push('Percent below fair must be between 0 and 90.');
  }
  if (errs.length) { errEl.textContent = errs.join(' '); errEl.style.display = 'block'; return; }
  errEl.style.display = 'none';
  state.alerts[name] = type === 'fair'
    ? { type: 'fair', target: null, pct: val }
    : { type: 'fixed', target: val, pct: null };
  sel.value = ''; targetEl.value = '';
  renderAlerts();
  updateTable();       // reflect the new flag on the board immediately
  persistAlert(name);  // auto-save
}

// ── Auto-save alerts: one row at a time (upsert on change, delete on remove) ──
async function persistAlert(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  const a = alertEntry(name);
  if (id == null || a == null) return;
  const { error } = await state.sbClient.from('alerts')
    .upsert({ user_id: state.sbUser.id, product_id: id, alert_type: a.type,
              target_price: a.type === 'fixed' ? a.target : null,
              below_pct:    a.type === 'fair'  ? a.pct    : null },
            { onConflict: 'user_id,product_id' });
  setStatus('portfolio-status', error ? '✕ Save failed: ' + error.message : '✓ Saved', !!error);
}

async function deleteAlertRow(name) {
  if (!state.sbUser) return;
  const id = state.sbProductIds[name];
  if (id == null) return;
  const { error } = await state.sbClient.from('alerts').delete()
    .eq('user_id', state.sbUser.id).eq('product_id', id);
  setStatus('portfolio-status', error ? '✕ Remove failed: ' + error.message : '✓ Removed', !!error);
}

// The alert editor. Wired once at start-up (app.js).
export function wireAlerts() {
  document.getElementById('alert-add-btn').addEventListener('click', addOrUpdateAlert);
  document.getElementById('alert-type').addEventListener('change', e => {
    const fair = e.target.value === 'fair';
    const inp = document.getElementById('alert-target');
    inp.placeholder = fair ? '% below fair, e.g. 10' : 'Buy below € / unit';
    inp.step = fair ? '1' : '0.01';
    inp.max  = fair ? '90' : '';
  });
}
