// Formatters: numbers, money in the display currency, HTML escaping, the type badge.
// Declarations only: nothing here runs at import time except building constants.

import { curMeta, fxRate } from './fx.js';
import { pnlColor } from './palette.js';
import { typeCategory, typeLabel } from '../../metrics.js';

export function fmt(v, dec=0) {
  if (v == null || isNaN(v)) return '—';
  return v.toLocaleString('de-DE', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}

// One definition of the product-type badge, so every listing renders it the
// same way: category tint (.type-BOX/ETB/BUNDLE/PACK) + the type's short label.
// The four category codes are themselves valid type codes, so passing a bucket
// (e.g. a rebalance suggestion's category) renders correctly too.
export function typeBadge(type) {
  if (type == null || type === '' || type === '—') return '—';
  const cat = typeCategory(type) || 'PACK';
  return `<span class="type-badge type-${cat}">${typeLabel(type)}</span>`;
}

export const withSign = (s, v) => (v > 0 ? '+' : v < 0 ? '−' : '') + s;

// A percentage change, signed and tinted (green up, red down); null → a muted dash.
export const chgSpan = v => v == null
  ? '<span style="color:var(--muted)">—</span>'
  : `<span style="color:${pnlColor(v)}">${withSign(fmt(Math.abs(v), 1) + '%', v)}</span>`;

export const round2 = v => Math.round(v * 100) / 100;

// Format an already-converted number with the active currency's symbol/suffix.
// Use this in chart axis ticks and tooltips, where Chart.js hands back values
// that are already in display-currency space (the plotted data was converted).
export function symFmt(n, dec = 0) {
  if (n == null || isNaN(n)) return '—';
  const meta = curMeta();
  return `${meta.symbol}${fmt(n, dec)}${meta.suffix}`;
}

// Format a canonical € amount in the active display currency (converts + labels).
// This is the everywhere formatter for money read out of the € data model.
export function money(vEur, dec = 0) {
  if (vEur == null || isNaN(vEur)) return '—';
  return symFmt(vEur * fxRate(), dec);
}

// External feed text goes into innerHTML, so escape it, and only allow http(s)
// links (a feed can't inject markup or a javascript: URL).
export const escHtml = s => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

export const safeUrl = u => (/^https?:\/\//i.test(String(u || '')) ? String(u) : '#');
