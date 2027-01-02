// The product drill-down — one product, one screen: the set identity, stats,
// verdict ingredients, data maturity, the user's holding, links, and the price
// and SV/Booster charts.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { fairPriceTrusted, loosePackFor } from '../app.js';
import { isBuySignal, isSellSignal } from '../analysis/board.js';
import { computeMomentum } from '../analysis/lenses.js';
import { registerRangeTarget, timePoints, timeTooltipTitle, timeXScale } from '../charts/time-axis.js';
import { fmt, money, symFmt, typeBadge } from '../core/format.js';
import { fxRate } from '../core/fx.js';
import { closeOverlay, openOverlay, registerOverlayCloser } from '../core/overlays.js';
import { COLOR, alpha, categoryColor, toneColor } from '../core/palette.js';
import { SET_LOGO_SKU_RE, ensureSetLogos, setLogoKey } from '../core/sets.js';
import { state } from '../core/state.js';
import { initScenario } from './scenario.js';
import { alertEntry, alertState } from '../portfolio/alerts.js';
import { portfolioRows } from '../portfolio/holdings.js';
import { VERDICT, boostersFromType, dataMaturity, fairPriceMaxAge, movingAverageSeries } from '../../metrics.js';

export let drillPriceChart = null;
export let drillSvbChart   = null;
export function openDrill(name) {
  const p = state.products.find(pp => pp.name === name);
  if (!p) return;
  state.drillProduct = name;
  // Set the accessible name first (focus moves in on open), then SHOW the modal,
  // then build the body. The charts must be created against a *visible*
  // container: a responsive Chart.js canvas built while the dialog is still
  // display:none measures 0×0, and depending on the entry point (opening from
  // the scatter's canvas click) never gets a resize callback — so it stays blank.
  // Rendering after the overlay is visible sizes every chart correctly.
  document.getElementById('drill-title').textContent = p.name;
  openOverlay('drill-modal');  // show first…
  renderDrill();               // …then fill it, with the charts sized to a visible box
}
export function closeDrill() {
  closeOverlay('drill-modal');
  if (drillPriceChart) { drillPriceChart.destroy(); drillPriceChart = null; }
  if (drillSvbChart)   { drillSvbChart.destroy();   drillSvbChart = null; }
  state.drillProduct = null;
}

// The drill-down's set-identity header. Always renders — a category-tinted
// accent (categoryColor), the set name as a mono label, and the type badge — so
// a product is never a blank title, and carries zero third-party-image rights.
// The TCGdex set logo is a best-effort *upgrade*: it swaps in over the set-name
// text on load, guarded on drillProduct so a late fetch can't paint onto another
// product; any miss (offline/blocked/unmatched/404) leaves the text identity.
function renderDrillIdentity(p) {
  const img    = document.getElementById('drill-logo');
  const nameEl = document.getElementById('drill-set-name');
  const setName = p.name.replace(SET_LOGO_SKU_RE, '').trim();

  document.getElementById('drill-identity').style.borderLeftColor = categoryColor(p.type);
  nameEl.textContent = setName;
  nameEl.hidden = false;
  document.getElementById('drill-type-badge').innerHTML = typeBadge(p.type);

  img.hidden = true;
  img.removeAttribute('src');
  ensureSetLogos().then(map => {
    if (state.drillProduct !== p.name) return;
    const base = map[setLogoKey(p.name)];
    if (!base) return;                                   // unmatched → set-name text stays
    img.onload  = () => { if (state.drillProduct === p.name) { img.hidden = false; nameEl.hidden = true; } };
    img.onerror = () => { img.hidden = true; nameEl.hidden = false; };
    img.alt = setName + ' set logo';
    img.src = base + '.png';
  });
}
export function renderDrill() {
  const p = state.products.find(pp => pp.name === state.drillProduct);
  if (!p) return;
  const m = computeMomentum(p.name);
  const v = p.verdict;

  document.getElementById('drill-title').textContent = p.name;
  renderDrillIdentity(p);

  // Verdict banner
  const vb = document.getElementById('drill-verdict');
  const vcol = toneColor(v?.tone);
  vb.style.color = vcol;
  vb.style.borderLeftColor = vcol;
  vb.textContent = v ? `${v.tone === 'good' ? '▲' : v.tone === 'bad' ? '▼' : '•'} ${v.label}` : '—';

  // Stat tiles
  const trusted = fairPriceTrusted();
  // Old sets past the fit's moving age limit get no fair price (vintage sealed is
  // collector-priced, off the value-density line — inverting the decayed fit would
  // invent a number). Explain that rather than a bare "—". The limit is derived
  // from the current fit, so it moves as the model refits (fairPriceMaxAge()).
  const maxAge = fairPriceMaxAge(state.ageFit);
  const beyondModel = p.fairPrice == null && maxAge != null && p.age != null && p.age > maxAge;
  const gapTxt = beyondModel ? `beyond age model (~${fmt(maxAge, 0)} yr)`
    : p.fairGap == null ? '—'
    : p.fairGap === 0 ? 'at fair'
    : `${Math.abs(p.fairGap)}% ${p.fairGap < 0 ? 'under' : 'over'}`;
  const gapCol = p.fairGap == null || !trusted ? 'var(--muted)' : p.fairGap < 0 ? 'var(--accent4)' : 'var(--accent2)';
  const pct = (val, dp = 1) => val == null ? '—' : `${val > 0 ? '+' : ''}${fmt(val, dp)}%`;
  const chCol = val => val == null ? 'var(--muted)' : val > 0.05 ? 'var(--accent4)' : val < -0.05 ? 'var(--accent2)' : 'var(--muted)';
  const relTxt = p.release ? new Date(p.release).toLocaleDateString('en-SE', { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
  const ageTxt = p.age == null ? '' : p.age < 0 ? 'upcoming' : `${fmt(p.age, 1)} yr old`;
  const stat = (k, v, s = '', vcol = 'var(--text)') =>
    `<div class="drill-stat"><div class="k">${k}</div><div class="v" style="color:${vcol}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
  // A bundled promo card (e.g. an ETB's stamped promo) isn't part of the set's
  // singles. The Live Price is the TRUE full price the buyer pays — we never reduce
  // it, or we'd show a false price; the promo is only netted out of the per-booster
  // value KPIs (SV/Booster). The note here just states the promo card's own value,
  // for reference — it makes no claim about the price.
  const promoNote = p.promoValue > 0 ? `${money(p.promoValue)} promo card` : '';
  const tiles = [
    stat('Live Price', p.price != null ? money(p.price) : '—', promoNote),
    stat('Fair Price', p.fairPrice != null ? money(p.fairPrice) : '—', gapTxt + (trusted ? '' : ' · low fit'), gapCol),
    stat('SV / Booster', `${fmt(p.svPerBooster, 1)}×`, `set value ${pct(m?.svSinceFirst)}`),
    stat('Set Value', p.setVal != null ? money(p.setVal) : '—', 'value of the set’s singles'),
    stat('Drawdown', m ? pct(m.drawdown) : '—', 'vs tracked peak', m && m.drawdown < -0.05 ? 'var(--accent2)' : 'var(--muted)'),
    stat('30d change', m ? pct(m.change30d) : '—', `7d ${m && m.change7d != null ? pct(m.change7d) : '—'}`, chCol(m?.change30d)),
    stat('Wtd. Score', fmt(p.score, 1), `age weight ${fmt(p.ageWeight, 2)}`),
    stat('Released', relTxt, ageTxt),
  ];
  // Loose pack price: reference only. Show the market price of a single booster
  // bought loose, and the premium a buyer pays per booster to buy sealed instead
  // (positive = sealed dearer per pack; negative = sealed cheaper in bulk). It is
  // never a ranked purchase — a loose pack has no sealed-box premium and would
  // otherwise top every list.
  const loose = loosePackFor(p);
  if (loose) {
    const boosters = p.boosters || boostersFromType(p.type);
    const prem = (loose.price > 0 && p.pricePerBooster != null)
      ? ((p.pricePerBooster - loose.price) / loose.price) * 100 : null;
    const premTxt = prem == null ? 'per single booster'
      : `sealed ${prem >= 0 ? '+' : '−'}${fmt(Math.abs(prem), 0)}% / booster`;
    tiles.push(stat('Loose pack price', money(loose.price), premTxt, 'var(--muted)'));
    // Sealed premium: the € you pay to buy sealed vs the same booster count bought
    // loose (price − loose × boosters). Positive = the premium for a sealed box;
    // negative = sealed is cheaper than the loose equivalent (a bulk discount,
    // highlighted green as the notable case).
    if (p.price != null && boosters) {
      const premEur = p.price - loose.price * boosters;
      const premEurTxt = `${premEur >= 0 ? '+' : '−'}${money(Math.abs(premEur))}`;
      tiles.push(stat('Sealed premium', premEurTxt, `vs ${boosters} loose packs`,
        premEur < 0 ? 'var(--accent4)' : 'var(--text)'));
    }
  }
  document.getElementById('drill-stats').innerHTML = tiles.join('');

  renderDrillLinks(p);
  renderDrillPriceChart(p);
  renderDrillSvbChart(p);
  renderDrillIngredients(p, m);
  renderDrillMaturity(p);
  renderDrillHolding(p);

  // The what-if sandbox is scoped to the product on screen: point it at this
  // product and seed the sliders from its current values.
  state.scenarioProduct = p.name;
  initScenario();
}
// Direct links to the source marketplaces so the user can go check listings /
// buy. Cardmarket uses the tracked product URL when we have one (the Links
// sheet / cloud), else a name search; eBay is always a name search. Built via
// DOM APIs so a stored URL can't break out of the attribute.
function renderDrillLinks(p) {
  const wrap = document.getElementById('drill-links');
  wrap.innerHTML = '';
  const cmUrl = state.productUrls[p.name]
    || `https://www.cardmarket.com/en/Pokemon/Products/Search?searchString=${encodeURIComponent(p.name)}`;
  const ebayUrl = `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent('Pokemon ' + p.name)}`;
  const label = document.createElement('span');
  label.className = 'k';
  label.textContent = 'Buy / view';
  wrap.appendChild(label);
  for (const [text, url] of [['Cardmarket', cmUrl], ['eBay', ebayUrl]]) {
    const a = document.createElement('a');
    a.className = 'text-link';
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.setAttribute('aria-label', `View ${p.name} on ${text} (opens in a new tab)`);
    a.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-link"/></svg>';
    a.appendChild(document.createTextNode(text));
    wrap.appendChild(a);
  }
}
function renderDrillPriceChart(p) {
  const h = state.historicalData[p.name] || { price: [], setVal: [] };
  const labels = state.histDates;
  // Convert to the active display currency for plotting; the axis/tooltip below
  // then label the already-converted values with symFmt (no second conversion).
  const rate = fxRate();
  const priceData = timePoints(labels.map((_, i) => h.price[i] != null ? h.price[i] * rate : null));
  const fair = p.fairPrice != null ? p.fairPrice * rate : null;
  const band = VERDICT.OVER_SOFT / 100; // the "fair — no edge" zone, ±this
  const flat = val => timePoints(labels.map(() => val));

  const datasets = [{
    label: 'Price', data: priceData, spanGaps: true,
    borderColor: COLOR.gold, backgroundColor: alpha(COLOR.gold, 0.06),
    tension: 0.35, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.gold, fill: false, order: 0,
  }];
  if (fair != null) {
    datasets.push(
      { label: '__bandTop', data: flat(fair * (1 + band)), borderWidth: 0, pointRadius: 0, fill: false, order: 3 },
      { label: '__bandBot', data: flat(fair * (1 - band)), borderWidth: 0, pointRadius: 0,
        backgroundColor: 'rgba(127,212,147,0.08)', fill: '-1', order: 3 },
      { label: 'Fair price', data: flat(fair), borderColor: 'rgba(255,255,255,0.45)',
        borderDash: [6, 5], borderWidth: 1.5, pointRadius: 0, fill: false, order: 2 },
    );
  }
  // 30-day moving average of the tracked price — a slow reference line that says
  // whether today sits rich or cheap vs its own trailing month, on the very series
  // the board ranks. Only appears where a real ~month of daily snapshots exists
  // behind a point (movingAverageSeries suppresses the sparse monthly region), so
  // it fills in as the daily history deepens. It smooths our already-blended daily
  // price, so it is a reference, not an independent market read — see the helper.
  const maPts = movingAverageSeries((h.price || []).map(v => v != null ? v * rate : null), labels);
  if (maPts.length) {
    datasets.push({
      label: '30-day avg', data: maPts, spanGaps: true,
      borderColor: alpha(COLOR.gold, 0.55), backgroundColor: 'transparent',
      borderDash: [3, 4], borderWidth: 1.5, tension: 0.35,
      pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.gold, fill: false, order: 1,
    });
  }
  // Loose-equivalent line: what this product's boosters would cost bought as
  // single loose packs (loose pack price × boosters), on the same € axis as the
  // sealed Price — the gap between the two lines is the sealed premium over time.
  // The loose pack accrues its own daily snapshots, so this fills in as the
  // tracked history grows. Only added when the set has a PACK with price history.
  const loose = loosePackFor(p);
  if (loose) {
    const lp = state.historicalData[loose.name];
    const lb = p.boosters || boostersFromType(p.type);
    if (lp && lp.price && lb) {
      const looseData = labels.map((_, i) => lp.price[i] != null ? lp.price[i] * lb * rate : null);
      if (looseData.some(v => v != null)) {
        datasets.push({
          label: `Loose equivalent (${lb}×)`, data: timePoints(looseData), spanGaps: true,
          borderColor: COLOR.blue, backgroundColor: alpha(COLOR.blue, 0.06),
          borderDash: [4, 4], tension: 0.35, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.blue,
          fill: false, order: 1,
        });
      }
    }
  }
  if (drillPriceChart) drillPriceChart.destroy();
  drillPriceChart = new Chart(document.getElementById('drill-price-chart'), {
    type: 'line',
    data: { datasets },   // {x,y} time points — no category labels
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: {
        legend: { labels: { color: COLOR.muted, font: { family: 'DM Mono', size: 10 }, boxWidth: 12,
          filter: item => !item.text.startsWith('__') } },
        tooltip: { callbacks: {
          title: timeTooltipTitle,
          label: ctx => ctx.dataset.label.startsWith('__') ? null : ` ${ctx.dataset.label}: ${symFmt(ctx.parsed.y)}`,
        } },
      },
      // Axes stay at every width: the drill-down is analytical (read a price on a
      // date) and there's no hover on touch, so a phone user needs the y-axis to
      // read values. (Only the Portfolio hero chart goes axeless on mobile — its
      // current-value tiles sit right above it.)
      scales: {
        x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, 'drill'),
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 }, callback: v => symFmt(v) } },
      },
    },
  });
}
function renderDrillSvbChart(p) {
  const h = state.historicalData[p.name] || { price: [], setVal: [] };
  const boosters = p.boosters || boostersFromType(p.type) || 1;
  // SV/Booster at each snapshot where both price and set value are present.
  const data = timePoints(state.histDates.map((_, i) => {
    const pr = h.price[i], sv = h.setVal[i];
    return (pr != null && pr > 0 && sv != null) ? (sv * boosters) / pr : null;
  }));
  if (drillSvbChart) drillSvbChart.destroy();
  drillSvbChart = new Chart(document.getElementById('drill-svb-chart'), {
    type: 'line',
    data: { datasets: [{
      label: 'SV / Booster', data, spanGaps: true,
      borderColor: COLOR.blue, backgroundColor: alpha(COLOR.blue, 0.06),
      tension: 0.35, pointRadius: 0, pointHoverRadius: 5, pointBackgroundColor: COLOR.blue, fill: true,
    }] },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: {
        title: timeTooltipTitle,
        label: ctx => ` ${ctx.parsed.y.toFixed(1)}× booster cost`,
      } } },
      scales: {
        x: timeXScale({ color: COLOR.axis, font: { family: 'DM Mono', size: 10 } }, 'drill'),
        y: { grid: { color: 'rgba(255,255,255,0.05)' }, ticks: { color: COLOR.axis, font: { family: 'DM Mono', size: 10 }, callback: v => v + '×' } },
      },
    },
  });
}
function renderDrillIngredients(p, m) {
  const row = (lbl, val, col = 'var(--text)') =>
    `<div class="drill-ingredient"><span class="lbl">${lbl}</span><span style="color:${col}">${val}</span></div>`;
  const trusted = fairPriceTrusted();
  const gap = p.fairGap == null ? 'no fair-price read'
    : `${p.fairGap === 0 ? 'at fair' : Math.abs(p.fairGap) + '% ' + (p.fairGap < 0 ? 'under' : 'over')} fair`;
  const fitTxt = state.ageFit ? `R² ${state.ageFit.r2.toFixed(2)} ${trusted ? '(trusted)' : '(weak — verdict ignores fair price)'}` : '—';
  // Momentum signal line, shown only when the buy flag or the sell caution fires
  // (the last-snapshot price move vs the set value) — the same signals the board
  // flags. Omitted when neither is active, to keep the readout to what matters.
  const signalRow = isSellSignal(p.name)
    ? row('Momentum signal', 'un-backed run-up — price rose, value didn’t follow', 'var(--accent2)')
    : isBuySignal(p.name)
    ? row('Momentum signal', 'buy opportunity — price dropped, value held', 'var(--accent4)')
    : '';
  document.getElementById('drill-ingredients').innerHTML = [
    row('Gap to fair price', gap, p.fairGap == null || !trusted ? 'var(--muted)' : p.fairGap < 0 ? 'var(--accent4)' : 'var(--accent2)'),
    row('Drawdown vs peak', m ? `${fmt(m.drawdown, 1)}%` : '—', m && m.drawdown <= VERDICT.NEAR_LOW ? 'var(--accent4)' : 'var(--muted)'),
    row('Set-value trend', m && m.svSinceFirst != null ? `${m.svSinceFirst > 0 ? '+' : ''}${fmt(m.svSinceFirst, 1)}% since first snapshot` : '—',
        m && m.svSinceFirst != null ? (m.svSinceFirst >= VERDICT.SV_MOVE ? 'var(--accent4)' : m.svSinceFirst <= -VERDICT.SV_MOVE ? 'var(--accent2)' : 'var(--muted)') : 'var(--muted)'),
    signalRow,
    row('Age-fit confidence', fitTxt, 'var(--muted)'),
  ].join('');
}
// The "how settled is this data?" readout: raw stability facts (age, how much
// history we have, and how much price/set value have swung) so a buyer can judge
// a young product's risk for themselves. Deliberately does NOT feed the verdict or
// the fair price — it only reports. Hidden entirely when there's no history to
// characterise. Swings are %, so no currency conversion; counts/days are units.
function renderDrillMaturity(p) {
  const sec = document.getElementById('drill-maturity-sec');
  const dm = dataMaturity(state.historicalData[p.name], state.histDates);
  if (!dm) { sec.style.display = 'none'; return; }
  sec.style.display = '';
  const row = (lbl, val, col = 'var(--text)') =>
    `<div class="drill-ingredient"><span class="lbl">${lbl}</span><span style="color:${col}">${val}</span></div>`;
  const span = dm.spanDays == null ? ''
    : dm.spanDays >= 60 ? ` over ${Math.round(dm.spanDays / 30)} mo`
    : ` over ${dm.spanDays} d`;
  const ageTxt = p.age == null ? '—' : p.age < 0 ? 'upcoming' : `${fmt(p.age, 1)} yr since release`;
  const swingTxt = v => v == null ? '—' : `${fmt(v, 0)}% peak-to-trough`;
  // A young product (below the age-weight threshold) is the risky case the note
  // is about — surface the age in the accent used elsewhere for "watch", not as a
  // verdict, just to draw the eye to what makes it unsettled.
  const young = p.age != null && p.age >= 0 && p.age < state.ageThreshold;
  document.getElementById('drill-maturity').innerHTML = [
    row('Age', ageTxt, young ? 'var(--accent)' : 'var(--muted)'),
    row('Tracked history', `${dm.snapshots} snapshot${dm.snapshots === 1 ? '' : 's'}${span}`,
        dm.snapshots < 3 ? 'var(--accent)' : 'var(--muted)'),
    row('Set-value swing', swingTxt(dm.svSwingPct), 'var(--muted)'),
    row('Price swing', swingTxt(dm.priceSwingPct), 'var(--muted)'),
  ].join('');
}
function renderDrillHolding(p) {
  const sec = document.getElementById('drill-holding-sec');
  const box = document.getElementById('drill-holding');
  if (!state.sbUser) { sec.style.display = 'none'; return; }
  sec.style.display = '';
  const h = state.holdings[p.name];
  const parts = [];
  if (h) {
    const r = portfolioRows().find(x => x.name === p.name);
    const pnlCol = r && r.pnl != null ? (r.pnl >= 0 ? 'var(--accent4)' : 'var(--accent2)') : 'var(--muted)';
    parts.push(`<div class="drill-ingredient"><span class="lbl">Holding</span><span>${fmt(r.qty)} × cost ${money(r.cost)}</span></div>`);
    parts.push(`<div class="drill-ingredient"><span class="lbl">Unrealised Profit & Loss</span><span style="color:${pnlCol}">${r.pnl != null ? (r.pnl >= 0 ? '+' : '') + money(r.pnl) + ` (${r.pnlPct != null ? (r.pnlPct * 100).toFixed(1) + '%' : '—'})` : '—'}</span></div>`);
  }
  const a = alertEntry(p.name);
  if (a) {
    const s = alertState(p.name);
    const hit = s && s.triggered;
    const lbl = a.type === 'fair'
      ? `≥${a.pct}% below fair${s && s.target != null ? ` (${money(s.target)})` : ''}`
      : `below ${money(a.target)}`;
    parts.push(`<div class="drill-ingredient"><span class="lbl">Price alert</span><span style="color:${hit ? 'var(--accent)' : 'var(--muted)'}">${hit ? '<svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg> ' : ''}buy ${lbl}${hit ? ' · hit' : ''}</span></div>`);
  }
  box.innerHTML = parts.length ? parts.join('') : `<div class="portfolio-empty" style="padding:14px;">No holding or alert set for this product — add one in the Portfolio tab.</div>`;
}

// Wired once at start-up (app.js). Backdrop click and Escape are core/overlays.js
// (which also returns focus to the row that opened the drill-down).
export function wireDrill() {
  registerOverlayCloser('drill-modal', () => closeDrill());
  // Its range pills re-window both charts.
  registerRangeTarget('drill', { charts: () => [drillPriceChart, drillSvbChart] });

  document.getElementById('drill-close').addEventListener('click', closeDrill);
}
