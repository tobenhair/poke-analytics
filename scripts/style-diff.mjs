// ============================================================
// Computed-style diff: prove a refactor changed nothing visible
// ============================================================
// Splitting index.html into css/ and js/ files (IMPLEMENTATION.md → "Split
// index.html into modules") must be invisible to a user. Pixel screenshots are
// a poor guard for that here: CI and dev machines render fonts differently, so
// baselines flake. Computed styles don't — and they say *what* changed (which
// property, on which element), not just "some pixels moved".
//
// Method:
//   1. Export a base git ref (default origin/main) to a temp directory with
//      `git archive`, and serve it beside the working tree.
//   2. Open the same views in both — each tab, the expanded board, the
//      drill-down, the enlarged chart — at a desktop and a phone viewport, in
//      static mode with the local CDN copies and reduced motion (the same setup
//      as the e2e specs), and let every animation finish.
//   3. In each page, fingerprint every element's full computed style (and its
//      ::before/::after when they render) keyed by its DOM path.
//      transition-* properties are left out: the reveal-on-scroll script tags
//      elements (and staggers their transition-delay) depending on when its
//      IntersectionObserver fires, which differs between two identical pages.
//   4. Compare. Any element whose fingerprint differs is re-read in full from
//      both pages and the differing properties are printed.
//
// It needs the DOM to be identical on both sides (it compares element by
// element), which is exactly the case for a pure CSS/JS move. A change that
// adds or removes elements shows up as "only in base / only in head" paths.
//
// A tool, not a CI gate (it needs git history and a browser, and a deliberate
// UI change is *supposed* to diff). Run it before merging a refactor step:
//   npm run style:diff                       # working tree vs origin/main
//   node scripts/style-diff.mjs --base HEAD~1
// Exits 1 when anything differs.
// ============================================================

import { chromium } from '@playwright/test';
import { createServer } from 'node:http';
import { execSync } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { ROOT } from './app-files.mjs';

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] != null ? args[i + 1] : fallback;
};
const BASE = arg('base', 'origin/main');
const MAX_REPORT = Number(arg('max', 20));
const ONLY = arg('only', null);   // run just the views whose "<viewport> · <view>" label contains this

const { routeLocalLibs, forceStaticMode, expandBoard } = await import(join(ROOT, 'tests/local-cdn.mjs'));

// ── Serve a directory ──
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
function serve(dir) {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(req.url.split('?')[0]);
    const file = join(dir, path === '/' ? 'index.html' : path);
    if (!file.startsWith(dir) || !existsSync(file)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () =>
    resolve({ server, url: `http://127.0.0.1:${server.address().port}` })));
}

// ── The views compared, per viewport ──
// Each `go` leaves the page in the state to fingerprint. Keep them to states a
// user reaches by clicking; both sides run the identical steps.
const VIEWS = [
  { name: 'welcome', go: async () => {} },
  { name: 'analysis', go: async (p) => { await p.locator('.tab-bar .tab-btn[data-tab="analysis"]').click(); } },
  { name: 'board expanded', go: async (p) => {
    await p.locator('.tab-bar .tab-btn[data-tab="analysis"]').click();
    await expandBoard(p);
  } },
  { name: 'relative lens', go: async (p) => {
    await p.locator('.tab-bar .tab-btn[data-tab="analysis"]').click();
    await p.locator('#board-lens .pill[data-lens="relative"]').click();
  } },
  { name: 'drill-down', go: async (p) => {
    await p.locator('.tab-bar .tab-btn[data-tab="analysis"]').click();
    await p.locator('#product-tbody .row-open').first().click();
  } },
  { name: 'enlarged chart', go: async (p) => {
    await p.locator('.tab-bar .tab-btn[data-tab="analysis"]').click();
    const b = p.locator('.chart-expand-btn[data-chart="scatter"]');
    await b.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await b.click();
  } },
  { name: 'data entry', go: async (p) => { await p.locator('.tab-bar .tab-btn[data-tab="entry"]').click(); } },
];
const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844 },
];

// Runs in the page: DOM path → FNV-1a hash of the full computed style.
function fingerprint() {
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      let i = 1;
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === e.tagName) i++;
      parts.unshift(`${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}:${i}`);
    }
    return parts.join('>');
  };
  const styleText = (el, pseudo) => {
    const cs = getComputedStyle(el, pseudo);
    if (pseudo && (cs.content === 'none' || cs.content === 'normal')) return '';
    // Sorted: Chrome enumerates custom properties (--radius, --text-lg, …) in
    // an order that varies between otherwise identical pages.
    const props = [];
    for (let i = 0; i < cs.length; i++) if (!cs[i].startsWith('transition')) props.push(cs[i]);
    return props.sort().map((k) => k + ':' + cs.getPropertyValue(k)).join(';');
  };
  const hash = (s) => {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(16);
  };
  const out = {};
  for (const el of document.querySelectorAll('body, body *')) {
    if (el.closest('svg.sprite')) continue;   // the icon sprite's <symbol> internals never render
    const p = pathOf(el);
    out[p] = hash(styleText(el) + '|' + styleText(el, '::before') + '|' + styleText(el, '::after'));
  }
  return out;
}

// Runs in the page: the full computed styles of the given paths, as objects.
function fullStyles(paths) {
  const byPath = new Map();
  const pathOf = (el) => {
    const parts = [];
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      let i = 1;
      for (let s = e.previousElementSibling; s; s = s.previousElementSibling) if (s.tagName === e.tagName) i++;
      parts.unshift(`${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}:${i}`);
    }
    return parts.join('>');
  };
  for (const el of document.querySelectorAll('body, body *')) byPath.set(pathOf(el), el);
  const read = (el, pseudo) => {
    const cs = getComputedStyle(el, pseudo);
    const o = {};
    for (let i = 0; i < cs.length; i++) if (!cs[i].startsWith('transition')) o[(pseudo || '') + cs[i]] = cs.getPropertyValue(cs[i]);
    return o;
  };
  return Object.fromEntries(paths.map((p) => {
    const el = byPath.get(p);
    return [p, el ? { ...read(el), ...read(el, '::before'), ...read(el, '::after') } : null];
  }));
}

async function openView(browser, url, vp, view) {
  const page = await browser.newPage({ viewport: { width: vp.width, height: vp.height } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await routeLocalLibs(page);
  await forceStaticMode(page);
  await page.goto(`${url}/?admin=1`);
  // The workbook has loaded once the splash is gone and the board has rows.
  await page.waitForFunction(() => document.querySelectorAll('#product-tbody tr').length > 1);
  await view.go(page);
  // Settle: finish every animation, then two frames for late layout.
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})));
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
  await page.waitForTimeout(300);
  return { page, errors };
}

// A page can still be changing when the animations report finished (a chart's
// resize callback, a late class toggle), so fingerprint until two consecutive
// reads agree — otherwise a transient state reads as a "difference".
async function stableFingerprint(page) {
  let prev = await page.evaluate(fingerprint);
  for (let i = 0; i < 12; i++) {
    await page.waitForTimeout(250);
    const next = await page.evaluate(fingerprint);
    const same = Object.keys(next).length === Object.keys(prev).length &&
      Object.keys(next).every((k) => prev[k] === next[k]);
    if (same) return next;
    prev = next;
  }
  throw new Error('page never settled (computed styles kept changing for 3s)');
}

// ── Main ──
const baseDir = mkdtempSync(join(tmpdir(), 'style-diff-base-'));
let exitCode = 0;
try {
  execSync(`git archive ${JSON.stringify(BASE)} | tar -x -C ${JSON.stringify(baseDir)}`, { cwd: ROOT, stdio: ['ignore', 'ignore', 'inherit'] });
} catch {
  console.error(`Could not export git ref "${BASE}". Fetch it first (git fetch origin main) or pass --base <ref>.`);
  process.exit(2);
}
const base = await serve(baseDir);
const head = await serve(ROOT);
const browser = await chromium.launch(
  process.env.PW_EXECUTABLE_PATH ? { executablePath: process.env.PW_EXECUTABLE_PATH } : {},
);

try {
  for (const vp of VIEWPORTS) {
    for (const view of VIEWS) {
      const label = `${vp.name} · ${view.name}`;
      if (ONLY && !label.includes(ONLY)) continue;
      const a = await openView(browser, base.url, vp, view);
      const b = await openView(browser, head.url, vp, view);
      try {
        const fa = await stableFingerprint(a.page);
        const fb = await stableFingerprint(b.page);
        const onlyBase = Object.keys(fa).filter((k) => !(k in fb));
        const onlyHead = Object.keys(fb).filter((k) => !(k in fa));
        const changed = Object.keys(fa).filter((k) => k in fb && fa[k] !== fb[k]);
        const errs = [...a.errors.map((e) => `base: ${e}`), ...b.errors.map((e) => `head: ${e}`)];

        if (!onlyBase.length && !onlyHead.length && !changed.length && !errs.length) {
          console.log(`✓ ${label} — ${Object.keys(fa).length} elements identical`);
          continue;
        }
        exitCode = 1;
        console.log(`✕ ${label} — ${changed.length} changed · ${onlyBase.length} only in base · ${onlyHead.length} only in head`);
        for (const e of errs) console.log(`    page error ${e}`);
        for (const p of onlyBase.slice(0, 5)) console.log(`    only in base: ${p}`);
        for (const p of onlyHead.slice(0, 5)) console.log(`    only in head: ${p}`);
        const show = changed.slice(0, MAX_REPORT);
        const sa = await a.page.evaluate(fullStyles, show);
        const sb = await b.page.evaluate(fullStyles, show);
        for (const p of show) {
          const diffs = Object.keys({ ...sa[p], ...sb[p] })
            .filter((k) => sa[p]?.[k] !== sb[p]?.[k])
            .map((k) => `${k}: ${sa[p]?.[k] ?? '∅'} → ${sb[p]?.[k] ?? '∅'}`);
          console.log(`    ${p}`);
          for (const d of diffs.slice(0, 8)) console.log(`        ${d}`);
          if (diffs.length > 8) console.log(`        … ${diffs.length - 8} more`);
        }
        if (changed.length > show.length) console.log(`    … ${changed.length - show.length} more changed elements (--max N)`);
      } finally {
        await a.page.close();
        await b.page.close();
      }
    }
  }
} finally {
  await browser.close();
  base.server.close();
  head.server.close();
  rmSync(baseDir, { recursive: true, force: true });
}

console.log(exitCode ? `\nComputed styles differ from ${BASE}.` : `\nNo computed-style differences from ${BASE}.`);
process.exit(exitCode);
