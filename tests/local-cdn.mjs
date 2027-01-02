// ============================================================
// Serve the CDN libraries from node_modules
// ============================================================
// index.html loads Chart.js, SheetJS and Google Fonts from CDNs at runtime.
// That is right for the deployed page (no build step) but wrong for a test: an
// outage, a proxy, or an offline machine turns a green suite red for reasons
// that have nothing to do with the code. Worse, the failure is confusing —
// without Chart.js the page raises its "required library" guard, an overlay
// that swallows pointer events, so the first symptom is an unrelated-looking
// click timeout rather than "the CDN was unreachable".
//
// The node_modules copies are pinned in package.json to the exact versions in
// index.html's <script> tags. If you bump one, bump the other — the versions
// are asserted below so a mismatch fails loudly instead of testing a different
// library than the one that ships.
// ============================================================

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import XLSX from 'xlsx';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

export const chartJs = readFileSync(join(root, 'node_modules/chart.js/dist/chart.umd.js'), 'utf8');
export const xlsxJs = readFileSync(join(root, 'node_modules/xlsx/dist/xlsx.full.min.js'), 'utf8');
// Hammer must be defined (window.Hammer) before the zoom plugin's UMD registers,
// so its route/copy is served like the others. Both power the full-screen
// chart's pinch/pan/wheel zoom.
export const hammerJs = readFileSync(join(root, 'node_modules/hammerjs/hammer.min.js'), 'utf8');
export const zoomJs = readFileSync(join(root, 'node_modules/chartjs-plugin-zoom/dist/chartjs-plugin-zoom.min.js'), 'utf8');

// Guard the pin: the served copy must be the version index.html asks for.
const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');
for (const [label, pkg, pattern] of [
  ['Chart.js', 'chart.js', /Chart\.js\/([0-9.]+)\/chart\.umd\.min\.js/],
  ['xlsx', 'xlsx', /xlsx\/([0-9.]+)\/xlsx\.full\.min\.js/],
  ['hammer.js', 'hammerjs', /hammer\.js\/([0-9.]+)\/hammer\.min\.js/],
  ['chartjs-plugin-zoom', 'chartjs-plugin-zoom', /chartjs-plugin-zoom\/([0-9.]+)\/chartjs-plugin-zoom\.min\.js/],
]) {
  const wanted = indexHtml.match(pattern)?.[1];
  const installed = JSON.parse(
    readFileSync(join(root, `node_modules/${pkg}/package.json`), 'utf8'),
  ).version;
  if (wanted && wanted !== installed) {
    throw new Error(
      `${label} version mismatch: index.html loads ${wanted} from the CDN but node_modules has ${installed}. ` +
      `Update the devDependency in package.json (or the CDN tag) so tests exercise the shipped version.`,
    );
  }
}

const js = (body) => ({ contentType: 'application/javascript', body });

// Fixed EUR→x rates for the Portfolio currency picker. The page fetches live
// rates on boot; left unstubbed, every spec would make a real call to
// Frankfurter — slow, offline-hostile, and non-deterministic (the picker's
// contents would depend on whether the network answered). Real values, frozen.
export const FX_RATES = { amount: 1, base: 'EUR', date: '2026-07-24', rates: { USD: 1.09, GBP: 0.84, SEK: 11.30 } };

/**
 * Route a page's external requests to local copies/stubs. Call before
 * page.goto(). Fonts are stubbed empty rather than served — they affect
 * nothing under test, and blocking them keeps the run offline-clean.
 *
 * A spec that wants different FX behaviour can register its own
 * `**frankfurter**` route afterwards: Playwright gives precedence to the most
 * recently registered matching handler.
 */
/**
 * Rewrite the inline SUPABASE_CONFIG to empty strings so the app boots in
 * plain static mode (SB_ENABLED = false → tryAutoLoad() → applyNewData()),
 * with no login gate and no cloud calls. Resilient to future edits of the
 * URL / key values. Call before page.goto(); shared by the smoke and a11y
 * specs, which both exercise the static path.
 */
export async function forceStaticMode(page) {
  await page.route(/\/(index\.html)?(\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.resourceType() !== 'document') return route.continue();
    const response = await route.fetch();
    let body = await response.text();
    body = body
      .replace(/url:\s*'[^']*'/, "url: ''")
      .replace(/anonKey:\s*'[^']*'/, "anonKey: ''");
    // Fulfill with an explicit content type rather than spreading the fetched
    // response — reusing its headers (Content-Length / encoding) would conflict
    // with the rewritten, shorter body and truncate the page.
    return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
  });
}

export async function routeLocalLibs(page) {
  await page.route('**cdnjs.cloudflare.com/**Chart.js**', (r) => r.fulfill(js(chartJs)));
  await page.route('**cdnjs.cloudflare.com/**xlsx**', (r) => r.fulfill(js(xlsxJs)));
  await page.route('**cdnjs.cloudflare.com/**hammer**', (r) => r.fulfill(js(hammerJs)));
  await page.route('**cdnjs.cloudflare.com/**chartjs-plugin-zoom**', (r) => r.fulfill(js(zoomJs)));
  await page.route('**fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: '' }));
  await page.route('**fonts.gstatic.com/**', (r) => r.abort());
  await page.route('**frankfurter**', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify(FX_RATES) }));
  // TCGdex set-logo API: stub to an empty catalogue so specs stay hermetic and
  // the drill-down exercises the no-logo (text-title) fallback deterministically.
  await page.route('**api.tcgdex.net/**', (r) => r.fulfill({ contentType: 'application/json', body: '[]' }));
}

// The board leads with a flat Top-N list and expands to a collapsible
// Era → Set → Product tree. Reveal every product row by (1) clicking the
// "show all" footer row so the grouped tree renders, then (2) clicking the first
// still-collapsed group repeatedly — each click re-renders the tbody, so re-query
// rather than cache — until nothing is collapsed. Finite and deterministic.
export async function expandBoard(page) {
  const showAll = page.locator('#product-tbody .board-more-btn');
  if ((await showAll.count()) > 0) await showAll.first().click();
  for (let i = 0; i < 300; i++) {
    const collapsed = page.locator('#product-tbody .grp-toggle[aria-expanded="false"]').first();
    if ((await collapsed.count()) === 0) break;
    await collapsed.click();
  }
}

// ── A workbook with a sealed index ──
// The repo workbook ends before August 2026, so it has no index. This one has
// three months of earlier dates, then INDEX_DAYS daily ones from 2026-08-01:
// five Booster Boxes rising 1% a day, five flat ETBs, and a loose pack whose
// price swings wildly. The pack is not in the index, so each day's move is the
// geometric mean of five +1% and five 0%: a level of 100 × 1.01^(days / 2).
// `bundleDays` adds five flat Bundles priced on only the first N daily dates.
// `packOnlyDays` adds N later dates on which only the pack has a price, so the
// index ends before the newest snapshot.
export const INDEX_DAYS = 40;
export const INDEX_LEVEL = 100 * 1.01 ** ((INDEX_DAYS - 1) / 2);

function indexWorkbook({ bundleDays = 0, packOnlyDays = 0 } = {}) {
  const day = (i) => new Date(Date.UTC(2026, 7, 1 + i)).toISOString().slice(0, 10);
  const daily = Array.from({ length: INDEX_DAYS + packOnlyDays }, (_, i) => day(i));
  const make = (type, label, year, price) => [1, 2, 3, 4, 5].map((n) => ({
    name: `Fixture ${n} ${label}`, type, release: `${year}-0${n + 3}-01`, setVal: 300 + n * 40, price: price(n),
  }));
  const products = [
    ...make('BOX', 'Booster Box', 2024, (n) => (i) => (100 + n * 20) * 1.01 ** Math.max(i, 0)),
    ...make('ETB', 'ETB', 2026, (n) => () => 40 + n * 5),
    { name: 'Fixture 1 Booster Pack', type: 'PACK', release: '2024-04-01', setVal: 340, price: (i) => (i % 4 < 2 ? 2 : 90) },
    ...(bundleDays ? make('BUNDLE', 'Booster Bundle', 2024, (n) => (i) => (i < bundleDays ? 30 + n : null)) : []),
  ];
  const rows = ['2026-05-01', '2026-06-01', '2026-07-01', ...daily].flatMap((date, at) =>
    products.map((p) => ({
      Product: p.name, 'Snapshot Date': date, 'Price (€)': p.type === 'PACK' || at - 3 < INDEX_DAYS ? p.price(at - 3) : null, 'Set Value (€)': p.setVal,
    })));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(
    products.map((p) => ({ Product: p.name, Type: p.type, 'Release Date': p.release }))), 'Summary');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Historical Data');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** Serve the workbook above instead of pokemon_data.xlsx. Call before page.goto(). */
export async function routeIndexWorkbook(page, opts) {
  const body = indexWorkbook(opts);
  await page.route('**/pokemon_data.xlsx', (r) => r.fulfill({
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body }));
}
