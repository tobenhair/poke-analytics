// The what-if sandbox inside the drill-down, always scoped to the product on
// screen (state.scenarioProduct): Set Value and price sliders through
// metrics.js scenarioOutcome().
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { money } from '../core/format.js';
import { COLOR, alpha } from '../core/palette.js';
import { state } from '../core/state.js';
import { scenarioOutcome } from '../../metrics.js';

export function initScenario() {
  const p = state.products.find(p => p.name === state.scenarioProduct);
  if (!p) return;

  const svSlider = document.getElementById('sv-slider');
  const priceSlider = document.getElementById('price-slider');

  // Set ranges: 0 to 3× current value
  const svMax = Math.round(p.setVal * 3 / 10) * 10;
  const priceMax = Math.round(p.price * 3 / 5) * 5;

  svSlider.min = 0; svSlider.max = svMax; svSlider.value = p.setVal;
  priceSlider.min = 0; priceSlider.max = priceMax; priceSlider.value = p.price;

  document.getElementById('sv-min-label').textContent = money(0);
  document.getElementById('sv-max-label').textContent = money(svMax);
  document.getElementById('sv-base-label').textContent = money(p.setVal) + ' (current)';
  document.getElementById('price-min-label').textContent = money(0);
  document.getElementById('price-max-label').textContent = money(priceMax);
  document.getElementById('price-base-label').textContent = money(p.price) + ' (current)';

  updateScenario();
}
export function updateScenario() {
  const p = state.products.find(pr => pr.name === state.scenarioProduct);
  if (!p) return;

  const svVal    = parseFloat(document.getElementById('sv-slider').value);
  const priceVal = parseFloat(document.getElementById('price-slider').value);

  document.getElementById('sv-display').textContent    = money(svVal);
  document.getElementById('price-display').textContent = money(priceVal);

  // The what-if math lives in metrics.js (scenarioOutcome) — same formulas as
  // deriveProducts, applied to the slider values.
  const out = scenarioOutcome(p, svVal, priceVal);
  const newSVB     = out.svPerBooster;
  const newScore   = out.score;
  const svbDelta   = out.svbDelta;
  const scoreDelta = out.scoreDelta;

  const maxSVB   = 400;
  const maxScore = 300;

  const fmtDelta = (d, dec=1) => {
    const sign = d >= 0 ? '+' : '';
    const col  = d >= 0 ? 'var(--accent4)' : 'var(--accent2)';
    return `<span style="color:${col}">${sign}${d.toFixed(dec)}</span>`;
  };

  // SV / Booster
  document.getElementById('out-svb').textContent = newSVB > 0 ? newSVB.toFixed(1) + '×' : '—';
  document.getElementById('out-svb-delta').innerHTML = Math.abs(svbDelta) > 0.05
    ? fmtDelta(svbDelta) + ' vs current'
    : '<span style="color:var(--muted)">no change</span>';
  document.getElementById('out-svb-bar').style.width = Math.min(100, (newSVB / maxSVB) * 100) + '%';

  // Weighted Score
  document.getElementById('out-score').textContent = newScore > 0 ? newScore.toFixed(1) : '—';
  document.getElementById('out-score-delta').innerHTML = Math.abs(scoreDelta) > 0.05
    ? fmtDelta(scoreDelta) + ' vs current'
    : '<span style="color:var(--muted)">no change</span>';
  document.getElementById('out-score-bar').style.width = Math.min(100, (newScore / maxScore) * 100) + '%';

  // Signal — the bucket comes from scenarioOutcome; only presentation here.
  const SIGNAL_UI = {
    'strong-buy': { text: 'Strong Buy — excellent score at this price',    color: 'var(--accent4)', border: alpha(COLOR.green, 0.3) },
    'watch':      { text: 'Watch — decent value, monitor for further drops', color: 'var(--accent)',  border: alpha(COLOR.gold, 0.3) },
    'neutral':    { text: 'Neutral — average value at this price point',   color: 'var(--accent3)', border: alpha(COLOR.blue, 0.3) },
    'avoid':      { text: 'Avoid — low value relative to cost',            color: 'var(--accent2)', border: alpha(COLOR.red, 0.3) },
  };
  const sig = document.getElementById('out-signal');
  const ui = SIGNAL_UI[out.signal];
  if (!ui) {
    sig.textContent = '—'; sig.style.color = 'var(--muted)'; sig.style.borderColor = 'var(--border)';
  } else {
    // innerHTML so the dot can be an icon: it inherits sig.style.color below,
    // which is the one thing the coloured-circle emoji could never do.
    sig.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-dot"/></svg> ' + ui.text;
    sig.style.color = ui.color; sig.style.borderColor = ui.border;
  }
}

// The what-if sliders. Wired once at start-up (app.js).
export function wireScenario() {
  document.getElementById('sv-slider').addEventListener('input', updateScenario);
  document.getElementById('price-slider').addEventListener('input', updateScenario);
  document.getElementById('scenario-reset').addEventListener('click', initScenario);
}
