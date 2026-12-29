// Colours — read from the CSS tokens (css/tokens.css), never re-typed: COLOR,
// per-category hues, alpha fills, the comparison-series palette.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs at import time except building constants.

import { typeCategory } from '../../metrics.js';

// Chart.js needs concrete colour strings, which is how a *second* palette grew
// here: #4fc3f7 / #81c784 / #f5c842 / #e8473f, near-duplicates of --accent3 /
// --accent4 / --accent / --accent2. They sat side by side on one screen — a BOX
// badge at #5cc7f2 above its own chart series at #4fc3f7 — close enough to read
// as a rendering bug. Resolving the tokens at runtime means there is one
// palette, defined once in :root, and a token edit reaches the charts too.
const CSS_VARS = getComputedStyle(document.documentElement);

const token = name => CSS_VARS.getPropertyValue(name).trim();

export const COLOR = {
  gold:  token('--accent'),    // primary / BUNDLE / emphasis
  red:   token('--accent2'),   // negative
  blue:  token('--accent3'),   // neutral / BOX
  green: token('--accent4'),   // positive / ETB
  purple: token('--accent5'),  // COLLECTION (variable-pack sets)
  muted: token('--muted'),     // axis labels that name data (product, currency)
  axis:  token('--chart-axis'),// grid/tick chrome, a step below muted
};

// Per-category colour, shared by every chart that colours by product type and by
// the .type-* badges. Keyed by the filter bucket (typeCategory), so an ETB10
// draws green like an ETB. PACK has no semantic hue → neutral muted.
export const CATEGORY_COLOR = { BOX: COLOR.blue, ETB: COLOR.green, BUNDLE: COLOR.gold, COLLECTION: COLOR.purple, PACK: COLOR.muted };

export const categoryColor = type => CATEGORY_COLOR[typeCategory(type)] || COLOR.muted;

// Chart fills want the same hue at low alpha. #rrggbb → rgba(), so the fill can
// never drift from the line it belongs to.
export const alpha = (hex, a) => {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map(c => c + c).join('') : h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

export function scoreColor(score) {
  if (score >= 120) return COLOR.green;
  if (score >= 80) return COLOR.gold;
  if (score >= 50) return COLOR.blue;
  return COLOR.red;
}

// Capped series palette — the legibility cap the design-review skill calls for.
// Six distinct hues: the three chart accent tokens plus three identity-only
// colours (a comparison line's colour is an identity, not a good/bad value cue,
// so it doesn't carry the gold/green/red meaning fixed elsewhere). Selection is
// capped at the palette length so the chart never grows illegible.
// Six distinguishable series. The first three are the tokens themselves; the
// last three exist because the token set has no fourth, fifth or sixth hue —
// they are declared here, once, rather than re-typed per chart.
const COMPARE_EXTRA = ['#b39ddb', '#e8975a', '#e5789f'];

export const COMPARE_PALETTE = [COLOR.blue, COLOR.gold, COLOR.green, ...COMPARE_EXTRA];

export const COMPARE_CAP = COMPARE_PALETTE.length;

// Profit & loss tint: positive green, negative red, zero muted.
export const pnlColor = v => v > 0 ? 'var(--accent4)' : v < 0 ? 'var(--accent2)' : 'var(--muted)';

export const toneColor = t => t === 'good' ? 'var(--accent4)' : t === 'bad' ? 'var(--accent2)' : 'var(--muted)';
