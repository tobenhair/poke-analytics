// Concentration & Rebalance: holding value by set / release year / type, the
// over-exposure flags, and fair-price-aware rebalance buys.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { analysisProducts, fairPriceTrusted } from '../app.js';
import { typeBadge } from '../core/format.js';
import { state } from '../core/state.js';
import { portfolioRows } from './holdings.js';
import { OVER_EXPOSED_SHARE, concentrationShares, groupSets, rebalanceSuggestions, typeCategory } from '../../metrics.js';

// Concentration & Rebalance: each bucket group (set / release year / type) leads
// with its top CONC_TOP_N buckets by value and expands per-group on demand, so a
// portfolio spread across many sets/years doesn't make the section a long scroll.
const CONC_TOP_N = 4;

// ── Portfolio balancer (concentration risk + fair-price rebalance) ──
// Reads the same portfolio rows, groups current value by set / release year /
// product type via the pure concentrationShares(), flags over-exposure, and —
// when over-exposed — lists under-fair-price products in areas you underweight
// (rebalanceSuggestions()). Signed-in, all derived client-side; wired via
// renderPortfolio() so it updates on load, data reload and every holding edit.
export function renderBalancer(portfolioRowsArg) {
  const host = document.getElementById('balancer-body');
  if (!host) return;
  const rows = (portfolioRowsArg || portfolioRows()).filter(r => r.curValue != null && r.curValue > 0);
  if (!rows.length) {
    host.innerHTML = `<div class="balancer-empty">Add holdings above to see how your position is spread across sets, release years and product types — and where the next euro would diversify you.</div>`;
    return;
  }

  // Set label per release date (a "set" = products sharing a release).
  const setNameByRelease = {};
  groupSets(state.products).forEach(s => { setNameByRelease[s.release] = s.label; });
  const setNameFor = key => setNameByRelease[key] || key || '—';

  // Enrich each holding with its set key, release-year era and type.
  const enriched = rows.map(r => {
    const p = state.products.find(pp => pp.name === r.name);
    return {
      name: r.name,
      value: r.curValue,
      cost: r.costValue,
      setKey: p ? p.release : '—',
      era: p && p.release ? String(p.release).slice(0, 4) : '—',
      // Bucket by filter category, not raw type, so an ETB and an ETB10 count as
      // the same "product type" for diversification (their pack count differs but
      // their market doesn't). The four categories are valid type codes, so the
      // badge in the rebalance list renders straight from this.
      type: typeCategory(r.type || (p ? p.type : null)) || '—',
    };
  });

  const bySet  = concentrationShares(enriched.map(r => ({ bucket: r.setKey, value: r.value, cost: r.cost })));
  const byEra  = concentrationShares(enriched.map(r => ({ bucket: r.era,    value: r.value, cost: r.cost })));
  const byType = concentrationShares(enriched.map(r => ({ bucket: r.type,   value: r.value, cost: r.cost })));

  // Each group leads with its top CONC_TOP_N buckets (already value-sorted, so
  // any over-exposed bucket — the highest-share ones — is always shown) and a
  // per-group toggle expands the rest, keeping the section short on a wide
  // portfolio. Over-exposed buckets beyond the cap are surfaced in the count.
  const groupHtml = (title, res, labelFor, key) => {
    const all = res.buckets;
    const expanded = state.balancerShowAll[key];
    const shown = expanded ? all : all.slice(0, CONC_TOP_N);
    const rowsHtml = shown.map(b => {
      const label = labelFor ? labelFor(b.bucket) : b.bucket;
      const pct = (b.valueShare * 100);
      return `<div class="conc-row${b.over ? ' over' : ''}">
          <div class="conc-head">
            <span class="conc-name" title="${label}">${label}${b.over ? ' ⚠' : ''}</span>
            <span class="conc-pct">${pct.toFixed(0)}%</span>
          </div>
          <div class="conc-bar"><div class="conc-fill" style="width:${Math.max(2, pct).toFixed(1)}%"></div></div>
        </div>`;
    }).join('');
    const moreBtn = all.length > CONC_TOP_N
      ? `<button type="button" class="board-more-btn conc-more" data-conc="${key}">${
          expanded ? `Show top ${CONC_TOP_N} ▴` : `Show all ${all.length} ▾`}</button>`
      : '';
    return `<div class="conc-group"><h4>${title}</h4>${rowsHtml}${moreBtn}</div>`;
  };

  // Headline concentration flag from the most-concentrated set.
  const topSet = bySet.buckets.find(b => b.over);
  const flag = topSet
    ? `<div class="balancer-flag">⚠ ${(topSet.valueShare * 100).toFixed(0)}% of your value rides on <strong>${setNameFor(topSet.bucket)}</strong> — a dip in one set would hit the whole position hard.</div>`
    : `<div class="balancer-flag ok">Well spread — no single set is over ${(OVER_EXPOSED_SHARE * 100).toFixed(0)}% of your value.</div>`;

  // Rebalance shortlist: under-fair-price products in sets/types you're not
  // over-exposed to, unheld sets first. Excludes over-exposed buckets.
  const trusted   = fairPriceTrusted();
  const overSets  = new Set(bySet.buckets.filter(b => b.over).map(b => b.bucket));
  const overTypes = new Set(byType.buckets.filter(b => b.over).map(b => b.bucket));
  const heldSets  = new Set(enriched.map(r => r.setKey));
  const suggestions = rebalanceSuggestions(
    analysisProducts().map(p => ({ name: p.name, type: typeCategory(p.type), setKey: p.release, fairGap: p.fairGap, fairTrusted: trusted })),
    { overSets, overTypes, heldSets, limit: 5 }
  );

  const suggestHtml = suggestions.length
    ? suggestions.map(s => `
        <div class="suggest-item">
          ${typeBadge(s.type)}
          <span class="suggest-name" title="${s.name}">${s.name}</span>
          <span class="suggest-set">${setNameFor(s.setKey)}${s.newSet ? ' · new set' : ''}</span>
          <span class="suggest-gap">${Math.abs(s.fairGap)}% under fair</span>
        </div>`).join('')
    : `<div class="balancer-note">No under-fair-price buys in sets you underweight right now${trusted ? '' : ' — the age fit is currently too weak to trust the fair price'}.</div>`;

  host.innerHTML = `
    ${flag}
    <div class="balancer-grid">
      ${groupHtml('By set', bySet, setNameFor, 'set')}
      ${groupHtml('By release year', byEra, null, 'era')}
      ${groupHtml('By product type', byType, null, 'type')}
    </div>
    <div class="balancer-suggest">
      <h4>Rebalance — next-euro shortlist</h4>
      ${suggestHtml}
    </div>`;

  host.querySelectorAll('.conc-more').forEach(btn => btn.addEventListener('click', () => {
    state.balancerShowAll[btn.dataset.conc] = !state.balancerShowAll[btn.dataset.conc];
    renderBalancer();
  }));
}
