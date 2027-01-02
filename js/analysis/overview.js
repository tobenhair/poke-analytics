// "Where to start" — the Analysis tab's one answer, four lenses (Safe pick,
// Best deal, Best value, Consider selling) — and the Welcome tab's
// At-a-glance KPI strip.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { visibleProducts } from './filters.js';
import { analysisProducts, fairPriceTrusted } from '../app.js';
import { fmt, money } from '../core/format.js';
import { state } from '../core/state.js';
import { openDrill } from '../drill/drill.js';
import { SELL, sellStrength, typeLabel } from '../../metrics.js';

export function updateKPIs() {
  // Sealed products only — loose packs are excluded from every ranking.
  const pool = analysisProducts();
  if (!pool.length) return;
  const sorted = [...pool].sort((a, b) => b.score - a.score);
  const topScore = sorted[0];
  document.getElementById('kpi-top').textContent = fmt(topScore.score, 1);
  document.getElementById('kpi-top-name').textContent = topScore.name;

  const bestVal = [...pool].sort((a, b) => b.svPerBooster - a.svPerBooster)[0];
  document.getElementById('kpi-best-val').textContent = fmt(bestVal.svPerBooster, 0) + '×';
  document.getElementById('kpi-best-val-name').textContent = bestVal.name;

  const newest = [...pool].sort((a, b) => new Date(b.release) - new Date(a.release))[0];
  document.getElementById('kpi-newest').textContent = new Date(newest.release).toLocaleDateString('en-SE', { month: 'short', day: 'numeric' });
  document.getElementById('kpi-newest-name').textContent = newest.name;
}

// Leads the Analysis tab with what is cheap right now and by how much, so the
// page opens on a conclusion rather than on the dataset. Everything here is
// already derived (fairGap, verdict); this is presentation, not new maths.
//
// The honesty rule: when the age fit is too weak to trust, the verdict already
// ignores the fair price — so this must not rank by it either. It falls back to
// the weighted score and says why, rather than presenting a ranking built on a
// number the rest of the page is disregarding.
// The lead "Where to start" block: one shortlist with three lenses instead of
// the old two competing top-lists. Safe pick (age-weighted score) is the default
// and the conservative recommendation; Best deal (fair-price gap) and Best value
// (SV/Booster) are the raw signals, shown on every card so you can see where they
// agree. Age-penalised newcomers (ageWeight < 1) are pulled into a "high raw
// value, but new" group so a shiny unsettled set can't masquerade as the top pick
// — the divergence the age weight exists to create is shown, not hidden.
const START_COUNT = 5;
// The sell lens is the exit-side mirror: it ranks by sellStrength() (most
// sell-worthy first), so its sort reads high→low like value/deal's own leaders.
const START_LENS = {
  safe:  { sort: (a, b) => b.score - a.score },
  deal:  { sort: (a, b) => (a.fairGap ?? 1e9) - (b.fairGap ?? 1e9) },
  value: { sort: (a, b) => b.svPerBooster - a.svPerBooster },
  sell:  { sort: (a, b) => sellStrength(b, fairPriceTrusted()) - sellStrength(a, fairPriceTrusted()) },
};
function syncLensPills(activeLens) {
  document.querySelectorAll('#start-lens .pill').forEach(p => {
    const on = p.dataset.lens === activeLens;
    p.classList.toggle('active', on);
    p.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}
// One card's three-metric line, the active lens emphasised.
function startMetrics(p, lens) {
  const gap = p.fairGap == null ? '—'
    : p.fairGap === 0 ? 'at fair'
    : `${Math.abs(p.fairGap)}% ${p.fairGap < 0 ? 'under' : 'over'}`;
  const m = [['safe', `score ${fmt(p.score, 0)}`], ['value', `${fmt(p.svPerBooster, 0)}× value`], ['deal', gap]];
  return `<div class="pick-metrics">${m.map(([k, t]) =>
    `<span class="pick-metric${k === lens ? ' active' : ''}">${t}</span>`).join('')}</div>`;
}
// The sell lens shows the exit-side facts instead of the buy triad: where the
// price sits vs fair (only when the fit is trustworthy), the 30-day move, and
// the un-backed-run-up tag when it's flagged. No per-item highlight — the lens
// pill already says what's active, and no fair claim is made on a weak fit.
function sellMetrics(p) {
  const trusted = fairPriceTrusted();
  const fair = (trusted && p.fairGap != null)
    ? `${Math.abs(p.fairGap)}% ${p.fairGap >= 0 ? 'over' : 'under'} fair`
    : 'fair n/a';
  const run = p.change30d != null ? `${p.change30d >= 0 ? '+' : ''}${fmt(p.change30d, 0)}% 30d` : '30d —';
  const items = [fair, run];
  if (p.runUp) items.push('un-backed run-up');
  return `<div class="pick-metrics">${items.map(t => `<span class="pick-metric">${t}</span>`).join('')}</div>`;
}
// The big right-hand figure — the active lens's headline number.
function startPrimary(p, lens) {
  if (lens === 'sell') {
    // The dominant sell driver: how far over fair (when trusted), else the
    // run-up magnitude. Red = caution, the page's negative tone.
    if (fairPriceTrusted() && p.fairGap != null && p.fairGap >= SELL.OVER_FAIR_MIN)
      return `<div class="pick-gap" style="color:var(--accent2)">${p.fairGap}%<span class="unit"> over</span></div>`;
    if (p.change30d != null && p.change30d > 0)
      return `<div class="pick-gap" style="color:var(--accent2)">+${fmt(p.change30d, 0)}%<span class="unit"> 30d</span></div>`;
    return `<div class="pick-gap">—</div>`;
  }
  if (lens === 'deal') {
    if (p.fairGap == null) return `<div class="pick-gap">—</div>`;
    const under = p.fairGap < 0;
    return `<div class="pick-gap"${under ? '' : ' style="color:var(--muted)"'}>${Math.abs(p.fairGap)}%<span class="unit"> ${under ? 'under' : 'over'}</span></div>`;
  }
  if (lens === 'value') return `<div class="pick-score">${fmt(p.svPerBooster, 0)}×<span class="unit"> value</span></div>`;
  return `<div class="pick-score">${fmt(p.score, 0)}<span class="unit"> score</span></div>`;
}
function startCard(p, lens, rank) {
  // The sell lens is worst-first, so a medal (which reads as "best") would be
  // wrong — rank 1 is the most sell-worthy, not a winner. Plain number there.
  const isSell = lens === 'sell';
  const medal = !isSell && (rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : '');
  const rankHtml = `<div class="pick-rank ${medal}">${rank}</div>`;
  // A young set (age weight < 1) is flagged in place: under Value it can top the
  // list, under Safe the same weight sinks it — the flag shows why it moved. It's
  // a buy-side note (about the score), so it's suppressed on the sell lens.
  const young = !isSell && p.ageWeight != null && p.ageWeight < 1;
  const flag = young
    ? `<div class="pick-flag">⚠ new set · age weight ${fmt(p.ageWeight, 2)} → score ${fmt(p.score, 0)}</div>` : '';
  return `
    <div class="pick-item${young ? ' is-new' : ''}">
      ${rankHtml}
      <div class="pick-info">
        <div class="pick-name"><button type="button" class="row-open" aria-haspopup="dialog">${p.name}</button></div>
        <div class="pick-meta">${typeLabel(p.type)} · ${money(p.price)}</div>
        ${isSell ? sellMetrics(p) : startMetrics(p, lens)}
        ${flag}
      </div>
      ${startPrimary(p, lens)}
    </div>`;
}
function wirePicks(container, picks) {
  [...container.querySelectorAll('.row-open')].forEach((btn, i) => {
    btn.addEventListener('click', () => openDrill(picks[i].name));
  });
}
export function renderOverview() {
  const lead = document.getElementById('overview-lead');
  const list = document.getElementById('overview-deals');
  const unprovenEl = document.getElementById('overview-unproven');
  if (!lead || !list) return;

  const pool = visibleProducts();   // pack-excluded and scoped to the global type filter
  const trusted = fairPriceTrusted();

  // The Deal lens leans on the fair price; when the fit is weak it isn't
  // trustworthy, so fall back to the safe pick and say so. The Sell lens keeps
  // ranking (sellStrength drops the fair term itself when the fit is weak — the
  // same honesty rule), but says it's leaning on run-ups alone.
  let lens = state.startLens, fitNote = '';
  if (lens === 'deal' && !trusted) {
    lens = 'safe';
    fitNote = ' The age fit is too weak to price against right now, so this falls back to the safe pick.';
  } else if (lens === 'sell' && !trusted) {
    fitNote = ' The age fit is too weak to price against right now, so this ranks by recent un-backed run-ups alone.';
  }
  syncLensPills(lens);

  // Every lens ranks the same pool; the metric decides. Safe uses the
  // age-weighted score, so a new set only reaches this list if it is strong
  // enough to survive its own penalty — which is exactly the point of the
  // penalty — and it's flagged ⚠ when it does. Deal ranks by gap to fair price
  // (headline %), Value by raw SV/Booster (headline ×), both showing the new
  // sets they naturally rank higher.
  lead.innerHTML = {
    safe:  `Ranked by <strong>age-weighted score</strong> — value adjusted for how settled a set is. A brand-new release earns a place here only if it's strong enough to survive the age penalty (marked ⚠ when it does).`,
    deal:  `Ranked by <strong>gap to fair price</strong> — the cheapest right now for their age. New sets are marked ⚠.`,
    value: `Ranked by <strong>value per booster</strong> — the most set value per booster, before any age adjustment. New sets are marked ⚠.`,
    sell:  `Ranked by <strong>how sell-worthy they look</strong> — most over fair price, or on an un-backed run-up (price rose while set value didn't follow). A momentum-and-fit read, not advice.`,
  }[lens] + fitNote;

  // The sell lens only lists genuine exit candidates (sellStrength > 0) — a
  // fairly-priced, quiet product doesn't belong on a "consider selling" list —
  // whereas the buy lenses always rank the whole visible pool.
  const candidates = lens === 'sell' ? pool.filter(p => sellStrength(p, trusted) > 0) : pool;
  const ranked = [...candidates].sort(START_LENS[lens].sort).slice(0, START_COUNT);
  if (unprovenEl) unprovenEl.innerHTML = '';   // (kept for layout; the group is now inline)

  if (!ranked.length) {
    list.innerHTML = `<div class="overview-empty">${lens === 'sell'
      ? 'Nothing looks over-valued right now — no tracked product is meaningfully over fair price or on an un-backed run-up.'
      : 'No products to rank — clear the type filter, or add data in Data Entry.'}</div>`;
    return;
  }
  list.innerHTML = ranked.map((p, i) => startCard(p, lens, i + 1)).join('');
  wirePicks(list, ranked);
}

// Wired once at start-up (app.js).
export function wireOverview() {
  // The "Where to start" lens toggle (Safe / Deal / Value) re-ranks the lead
  // shortlist without touching anything else. syncLensPills() reflects the
  // effective lens (Deal falls back to Safe on a weak fit).
  document.querySelectorAll('#start-lens .pill').forEach(pill => {
    pill.addEventListener('click', () => {
      state.startLens = pill.dataset.lens;
      renderOverview();
    });
  });
}
