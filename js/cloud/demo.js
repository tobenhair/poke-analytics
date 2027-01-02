// The logged-out demo page: the anonymous read of the newest sets, its
// read-only panels, and the animated sample charts (illustrative data, badged
// Sample — the demo never shows a real fair price).
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.
//
// ── Demo "see it in action" illustrations ──
// Three sample SVG charts that draw on when scrolled into view, teaching the
// pitch's ideas. Illustrative data only, badged "Sample" — never a real
// product's fair price, so the demo honesty rule holds. Animation is CSS-driven,
// gated on `.in-view` (mountDemoVizzes's IntersectionObserver) and reduced-motion
// safe. The classes viz-draw/viz-fade/viz-pop/viz-grow/viz-pulse map to keyframes
// in the stylesheet; per-element timing is the inline `--d` custom property.

import { recordView, reportClientError } from './beacons.js';
import { allSnapshots } from './client.js';
import { fmt, typeBadge } from '../core/format.js';
import { state } from '../core/state.js';
import { deriveProducts, setLabel, typeCategory } from '../../metrics.js';

// Chart 1 — value density vs age, with the "normal for age" fit line and one
// under-the-line highlight (steps "value, not price" + "age moves the bar").
function scatterVizSVG() {
  const pts = [[0.3,150,'a4'],[0.5,182,'a3'],[0.8,206,'a'],[1.0,170,'a3'],[1.3,146,'a4'],[1.6,152,'a3'],
    [1.9,96,'a4',1],[2.2,150,'a3'],[2.6,140,'a'],[3.0,130,'a3'],[3.5,120,'a4'],[4.2,96,'a3'],[5.0,86,'a'],[6.0,62,'a3']];
  const col = { a:'var(--accent)', a3:'var(--accent3)', a4:'var(--accent4)' };
  const X0=66,X1=610,Y0=40,Y1=214, AX=6.5, VLO=40,VHI=215;
  const xAt=a=>X0+(a/AX)*(X1-X0), yAt=v=>Y1-((v-VLO)/(VHI-VLO))*(Y1-Y0), fitY=a=>190-21*a;
  const grid=[70,110,150,190].map(v=>`<line x1="${X0}" y1="${yAt(v).toFixed(1)}" x2="${X1}" y2="${yAt(v).toFixed(1)}"/>`).join('');
  const xl=[0,1,2,3,4,5,6].map(a=>`<text class="ax" x="${xAt(a).toFixed(1)}" y="234" text-anchor="middle">${a}${a===6?'yr':''}</text>`).join('');
  const dots=pts.map(([a,v,c,hl],i)=>{
    const x=xAt(a).toFixed(1), y=yAt(v).toFixed(1), d=(0.1+i*0.09).toFixed(2);
    const ring=hl?`<circle class="viz-pop viz-pulse" style="--d:2.1s" cx="${x}" cy="${y}" r="12" fill="none" stroke="${col[c]}" stroke-width="2"/>`:'';
    return `${ring}<circle class="viz-pop" style="--d:${d}s" cx="${x}" cy="${y}" r="${hl?6.5:6}" fill="${col[c]}" fill-opacity="${hl?1:0.85}" stroke="var(--bg)" stroke-width="1.5"/>`;
  }).join('');
  const hx=xAt(1.9), hy=yAt(96);
  return `<svg class="viz-svg" viewBox="0 0 640 244" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sample chart: value per booster versus age, with a fitted line">
    <text class="ax" x="66" y="30">value / booster</text><text class="ax" x="610" y="234" text-anchor="end">age →</text>
    <g class="grid">${grid}</g>${xl}
    <path class="viz-draw" style="--d:.8s" d="M${xAt(0).toFixed(1)},${yAt(fitY(0)).toFixed(1)} L${xAt(AX).toFixed(1)},${yAt(fitY(AX)).toFixed(1)}" pathLength="1" fill="none" stroke="var(--muted)" stroke-width="2" stroke-dasharray="6 5"/>
    ${dots}
    <g class="viz-fade" style="--d:2.4s"><rect x="${(hx+16).toFixed(0)}" y="${(hy-14).toFixed(0)}" width="182" height="34" rx="8" fill="var(--bg3)" stroke="var(--hairline)"/>
      <text x="${(hx+28).toFixed(0)}" y="${(hy+1).toFixed(0)}" font-size="12.5" fill="var(--accent4)" font-weight="600">Under the line</text>
      <text x="${(hx+28).toFixed(0)}" y="${(hy+15).toFixed(0)}" font-size="11" fill="var(--muted)">underpriced for its age</text></g>
  </svg>`;
}

// Chart 2 — actual price (draws on) vs the fair-price line, ending under fair.
function fairPriceVizSVG() {
  const price=[182,178,171,151,141,133,129,136,143,139,130], fair=[166,165,164,162,160,158,156,155,153,151,150];
  const X0=64,X1=612,Y0=40,Y1=206, LO=118,HI=192;
  const xAt=i=>X0+(i/(price.length-1))*(X1-X0), yAt=v=>Y1-((v-LO)/(HI-LO))*(Y1-Y0);
  const ln=a=>a.map((v,i)=>`${i?'L':'M'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
  const dx=xAt(price.length-1), dy=yAt(price[price.length-1]);
  const grid=[130,150,170,190].map(v=>`<line x1="${X0}" y1="${yAt(v).toFixed(1)}" x2="${X1}" y2="${yAt(v).toFixed(1)}"/>`).join('');
  const months=['Jan','','Mar','','May','','Jul','','Sep','','Now'];
  const xl=months.map((m,i)=>m?`<text class="ax" x="${xAt(i).toFixed(1)}" y="228" text-anchor="middle">${m}</text>`:'').join('');
  return `<svg class="viz-svg" viewBox="0 0 640 238" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sample chart: actual price versus fair price over time">
    <defs><linearGradient id="vfpg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--accent)" stop-opacity="0.20"/><stop offset="1" stop-color="var(--accent)" stop-opacity="0"/></linearGradient></defs>
    <g class="grid">${grid}</g>${xl}
    <path class="viz-fade" style="--d:1.2s" d="${ln(price)} L${X1},${Y1} L${X0},${Y1} Z" fill="url(#vfpg)"/>
    <path class="viz-fade" style="--d:.5s" d="${ln(fair)}" fill="none" stroke="var(--accent4)" stroke-width="2" stroke-dasharray="7 5"/>
    <path class="viz-draw" style="--d:.5s" d="${ln(price)}" pathLength="1" fill="none" stroke="var(--accent)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
    <circle class="viz-pulse" style="--d:2.5s" cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="5" fill="var(--accent)"/>
    <circle class="viz-pop" style="--d:2.2s" cx="${dx.toFixed(1)}" cy="${dy.toFixed(1)}" r="4.5" fill="var(--accent)" stroke="var(--bg)" stroke-width="2"/>
    <g class="viz-fade" style="--d:2.5s"><rect x="${(dx-190).toFixed(0)}" y="${(dy-44).toFixed(0)}" width="180" height="34" rx="8" fill="var(--bg3)" stroke="var(--hairline)"/>
      <text x="${(dx-178).toFixed(0)}" y="${(dy-28).toFixed(0)}" font-size="12.5" fill="var(--accent4)" font-weight="600">€130 · 13% under fair</text>
      <text x="${(dx-178).toFixed(0)}" y="${(dy-15).toFixed(0)}" font-size="11" fill="var(--muted)">a buying window</text></g>
  </svg>`;
}

// Chart 3 — 30-day change by set as diverging bars (grow from the centre line);
// green up / red down, the biggest dip flagged as a buying window.
function momentumVizSVG() {
  const rows=[['Prismatic',9],['Surging',4],['151',-3],['Obsidian',-8],['Paldea',-14],['Twilight',-18]];
  const CX=316, BAR=176, MAXABS=20, Y0=22, RH=30, H=Y0+rows.length*RH+6;
  const bars=rows.map(([name,chg],i)=>{
    const y=Y0+i*RH, w=Math.min(Math.abs(chg)/MAXABS,1)*BAR, pos=chg>=0;
    const x=pos?CX:CX-w, go=pos?'left':'right', col=pos?'var(--accent4)':'var(--accent2)';
    const dip=chg===-18;
    return `<g>
      <text class="ax" x="8" y="${y+12}">${name}</text>
      <rect class="viz-grow" style="--go:${go}; --d:${(0.15+i*0.14).toFixed(2)}s" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="16" rx="3" fill="${col}" fill-opacity="${dip?1:0.85}"/>
      <text class="viz-fade" style="--d:${(0.9+i*0.14).toFixed(2)}s" x="${(pos?CX+w+8:CX-w-8).toFixed(1)}" y="${y+12}" text-anchor="${pos?'start':'end'}" font-size="12" fill="${col}">${pos?'+':''}${chg}%${dip?' · a dip':''}</text>
    </g>`;
  }).join('');
  return `<svg class="viz-svg" viewBox="0 0 640 ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Sample chart: 30-day price change by set">
    <line x1="${CX}" y1="14" x2="${CX}" y2="${H-8}" stroke="var(--hairline)"/>
    <text class="ax" x="${CX}" y="12" text-anchor="middle">30-day change</text>
    ${bars}
  </svg>`;
}

// Mount the sample charts into their placeholders and reveal-on-scroll (drawing
// them on only when reached), then *replay* the build on a slow loop so a visitor
// who scrolls past mid-build — or lingers — keeps seeing it read the product. The
// loop is JS-driven (remove/re-add .in-view, each iteration finite) rather than
// CSS `infinite`, so it never hangs the a11y settle() helper; it pauses while the
// panel is off-screen and is skipped entirely under reduced motion (the CSS then
// holds the finished charts static). Idempotent; falls back to shown-immediately
// without IntersectionObserver.
const VIZ_REPLAY_MS = 6500;   // build (~3.4s) + a beat to read, then reset & replay

function mountDemoVizzes() {
  const map = { 'demo-viz-scatter': scatterVizSVG, 'demo-viz-fair': fairPriceVizSVG, 'demo-viz-momentum': momentumVizSVG };
  Object.entries(map).forEach(([id, fn]) => {
    const el = document.getElementById(id);
    if (el && !el.dataset.mounted) { el.innerHTML = fn(); el.dataset.mounted = '1'; }
  });
  const vizzes = [...document.querySelectorAll('.demo-viz')];
  if (!('IntersectionObserver' in window)) { vizzes.forEach(v => v.classList.add('in-view')); return; }
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const io = new IntersectionObserver((entries) => {
    entries.forEach(e => {
      const v = e.target;
      if (e.isIntersecting) {
        v.classList.add('in-view');
        if (!reduce && !v._vizTimer) {
          v._vizTimer = setInterval(() => {
            v.classList.remove('in-view');
            void v.offsetWidth;           // force reflow so the CSS animations restart
            v.classList.add('in-view');
          }, VIZ_REPLAY_MS);
        }
      } else if (v._vizTimer) {
        clearInterval(v._vizTimer); v._vizTimer = null;   // pause the loop off-screen
      }
    });
  }, { threshold: 0.25 });
  vizzes.forEach(v => io.observe(v));
}

// ── Pre-login demo ──
// Loads whatever the anon RLS policy exposes (the 3 newest release-date sets),
// derives the same metrics as the full app, groups by set, and renders read-only
// cards. Runs as the anonymous Supabase role, so it returns only the demo slice.
export async function loadDemo() {
  let productList = [], snapList = [];
  try {
    const [prodRes, snapRes] = await Promise.all([
      state.sbClient.from('products').select('*'),
      allSnapshots(),   // paginated — RLS still scopes anon to the demo slice
    ]);
    if (prodRes.error) throw prodRes.error;
    if (snapRes.error) throw snapRes.error;
    productList = prodRes.data || [];
    snapList    = snapRes.data || [];
  } catch (err) {
    console.warn('Demo load failed:', err.message || err);
    reportClientError({ message: 'Demo load failed: ' + (err.message || err), stack: err.stack });
  }

  const histDatesLocal = [...new Set(snapList.map(s => s.snapshot_date))].sort();
  const hist = {};
  const demoProducts = productList.map(p => {
    const byDate = {};
    snapList.filter(s => s.product_id === p.id).forEach(r => { byDate[r.snapshot_date] = r; });
    hist[p.name] = {
      price:  histDatesLocal.map(d => byDate[d]?.price ?? null),
      setVal: histDatesLocal.map(d => byDate[d]?.set_value ?? null),
      promo:  histDatesLocal.map(d => byDate[d]?.promo_value ?? null),
    };
    return {
      name: p.name, type: String(p.type).toUpperCase(), release: p.release,
      boosters: null, age: null, price: null, setVal: null,
      pricePerBooster: null, svPerBooster: null, ageWeight: null, score: null,
    };
  });
  deriveProducts(demoProducts, hist);
  // Loose packs (type PACK) are reference data, not ranked products — keep them
  // out of the demo's set tables just as the full app keeps them out of analysis.
  const usable = demoProducts.filter(p => p.price != null && p.setVal != null && typeCategory(p.type) !== 'PACK');

  // Group by release date, newest first, keep the 3 most recent dates.
  const dates = [...new Set(usable.map(p => p.release))].sort().reverse().slice(0, 3);
  const groups = dates.map(d => ({
    date: d,
    products: usable.filter(p => p.release === d)
                    .sort((a, b) => b.svPerBooster - a.svPerBooster),
  }));
  renderDemo(groups);
  mountDemoVizzes();        // sample "see it in action" charts, revealed on scroll
  recordView('demo');      // anonymous view count for the logged-out surface
  if (window.__hideAppLoader) window.__hideAppLoader();   // demo is ready — drop the splash
}

// Longest common prefix of the product names in a set → a readable set name.
// Set display name for the demo grouping — delegates to the shared, unit-tested
// setLabel() in metrics.js so the demo and the §06/§08 comparison views name a
// set the same way.
function demoSetName(products) {
  return setLabel(products.map(p => p.name));
}

function renderDemo(groups) {
  const host = document.getElementById('demo-sets');
  if (!groups.length) {
    host.innerHTML = '<div class="demo-empty">Preview unavailable right now — sign in to view the dashboard.</div>';
    return;
  }
  host.innerHTML = groups.map((g) => {
    const dateLabel = new Date(g.date).toLocaleDateString('en-SE', { year: 'numeric', month: 'long', day: 'numeric' });
    const n = g.products.length;
    const rows = g.products.map(p => {
      const svClass = p.svPerBooster >= 150 ? 'val-excellent' : p.svPerBooster >= 80 ? 'val-good' : 'val-poor';
      return `<tr>
        <td class="product-name" title="${p.name}">${p.name}</td>
        <td>${typeBadge(p.type)}</td>
        <td class="num">${fmt(p.price)}</td>
        <td class="num">${fmt(p.setVal)}</td>
        <td class="num">${fmt(p.pricePerBooster, 1)}</td>
        <td class="num ${svClass}">${fmt(p.svPerBooster, 1)}×</td>
      </tr>`;
    }).join('');
    // Each set is a .panel with its name as the .panel-title — an <h3>, which
    // nests correctly under the section's <h2>. It used to emit its own
    // section-eyebrow <h2> per set, which flattened the outline and made each
    // set look like a top-level section of the page rather than one sample.
    return `
      <div class="panel" style="margin-bottom:24px;">
        <div class="panel-header">
          <h3 class="panel-title">${demoSetName(g.products)}</h3>
          <div class="panel-badge">${dateLabel} · ${n} product${n > 1 ? 's' : ''}</div>
        </div>
        <!-- tabindex="0" because these six columns scroll sideways on a phone
             and nothing inside the wrapper is focusable — without it the region
             cannot be scrolled by keyboard at all. Same rule as §05/§07; the
             board is exempt only because its rows carry .row-open buttons. -->
        <div class="table-wrap" style="max-height:none;" tabindex="0"
             role="group" aria-label="${demoSetName(g.products)} — tracked products">
          <table>
            <thead><tr>
              <th>Product</th>
              <th>Type</th>
              <th style="text-align:right">Price (€)</th>
              <th style="text-align:right">Set Value (€)</th>
              <th style="text-align:right">€/Booster</th>
              <th style="text-align:right">SV/Booster</th>
            </tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
  }).join('');
}
