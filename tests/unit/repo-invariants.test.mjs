// ============================================================
// Cross-file invariants
// ============================================================
// Some facts have to be stated in two files that no compiler, linter or test
// otherwise relates. Nothing catches the drift, and the failure modes are
// silent and security-shaped — so they are asserted here.
//
// This file is deliberately *not* about metrics (that is metrics.test.mjs). It
// exists for "these two files must agree" rules.
// ============================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appFiles } from '../../scripts/app-files.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('the admin UUID matches between the RLS policy and the client config', () => {
  // supabase/schema.sql's is_admin() is the REAL write boundary — every admin
  // write policy calls it. index.html's SUPABASE_CONFIG.adminUserId only drives
  // UI gating (revealing Data Entry and cloud-save).
  //
  // Drift is silent and confusing in both directions:
  //   client UUID wrong → the admin sees no Data Entry tab, or a non-admin sees
  //     one whose every save is then rejected by RLS;
  //   schema UUID wrong → the intended admin's writes are refused server-side
  //     with the UI still inviting them.
  // Neither raises an error the app can show, so assert it here instead.
  const schema = read('supabase/schema.sql');
  const client = read('index.html');

  const inSchema = schema.match(/auth\.uid\(\)\s*=\s*'([0-9a-f-]{36})'::uuid/i)?.[1];
  const inClient = client.match(/adminUserId:\s*'([0-9a-f-]{36})'/i)?.[1];

  assert.ok(inSchema, 'could not find the admin UUID in public.is_admin() (supabase/schema.sql) — ' +
    'if the policy was restructured, update this test to match');
  assert.ok(inClient, 'could not find adminUserId in SUPABASE_CONFIG (index.html)');
  assert.equal(inClient, inSchema,
    'SUPABASE_CONFIG.adminUserId (index.html) and public.is_admin() (supabase/schema.sql) disagree. ' +
    'They name the same account: the schema decides who may actually write, the client only decides ' +
    'who is shown the controls. Change both, and re-run schema.sql against the project.');
});

test('the Supabase config placeholders are either all blank or all filled', () => {
  // Half-configured is the one state with no sensible behaviour: boot() treats
  // url+anonKey as the switch between static and cloud mode, so a filled URL
  // with a blank key gives a page that thinks it is in cloud mode and cannot
  // reach the cloud. Blank (static/demo deployment) and filled are both valid.
  const client = read('index.html');
  const url = client.match(/url:\s*'([^']*)'/)?.[1];
  const anonKey = client.match(/anonKey:\s*'([^']*)'/)?.[1];
  assert.equal(
    Boolean(url) === Boolean(anonKey), true,
    `SUPABASE_CONFIG is half-filled (url: ${url ? 'set' : 'blank'}, anonKey: ${anonKey ? 'set' : 'blank'}). ` +
    'Fill both to enable cloud mode, or blank both for the static/xlsx deployment.',
  );
});

// ── The split-out app files (css/, js/) — see IMPLEMENTATION.md ──
// index.html is being split into css/*.css and js/**/*.js. Two silent failures
// come with that, and both are asserted here:
//   • a file missing from the service worker's precached SHELL works online and
//     breaks only for an offline / installed-app user, who can't report it;
//   • a file nothing loads (no <link>, no import) is dead weight that looks live.

// The precached shell list, read out of sw.js.
function swShell() {
  const block = read('sw.js').match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(block, 'could not find `const SHELL = [ … ];` in sw.js');
  return [...block[1].matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1].replace(/^\.\//, ''));
}

test('the service worker precaches every app file, and only files that exist', () => {
  const shell = swShell();
  const { css, js } = appFiles(root);
  for (const f of ['index.html', 'metrics.js', ...css, ...js]) {
    assert.ok(shell.includes(f),
      `sw.js SHELL is missing "./${f}" — the app would load online but break offline. ` +
      'Add it, and bump CACHE in sw.js so installed apps pick up the new list.');
  }
  for (const f of shell.filter((f) => f !== '')) {
    assert.ok(existsSync(join(root, f)), `sw.js SHELL lists "./${f}", which does not exist — install would fail`);
  }
});

// Relative import specifiers in a JS (or inline-module) source.
const importsOf = (src) => [
  ...src.matchAll(/\b(?:import|export)\b[^'"`;]*?\bfrom\s*['"](\.{1,2}\/[^'"]+)['"]/g),
  ...src.matchAll(/\bimport\s*['"](\.{1,2}\/[^'"]+)['"]/g),
  ...src.matchAll(/\bimport\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g),
].map((m) => m[1]);

test('every css/ and js/ file is loaded by the page, and every import resolves', () => {
  const html = read('index.html');
  const { css, js } = appFiles(root);

  const linked = [...html.matchAll(/<link\b[^>]*rel=["']stylesheet["'][^>]*href=["']([^"']+)["']/g)]
    .map((m) => m[1].replace(/^\.\//, ''));
  for (const f of css) assert.ok(linked.includes(f), `${f} exists but index.html has no <link rel="stylesheet" href="${f}">`);

  // Walk the module graph from index.html: <script src> plus the inline
  // modules' own imports, then each file's relative imports.
  const seen = new Set();
  const queue = [
    ...[...html.matchAll(/<script\b[^>]*type=["']module["'][^>]*src=["']([^"']+)["']/g)].map((m) => m[1].replace(/^\.\//, '')),
    ...[...html.matchAll(/<script\b[^>]*type=["']module["'][^>]*>([\s\S]*?)<\/script>/g)]
      .flatMap((m) => importsOf(m[1]).map((s) => posix.normalize(s))),
  ];
  while (queue.length) {
    const f = queue.shift();
    if (seen.has(f)) continue;
    assert.ok(existsSync(join(root, f)), `"${f}" is imported but does not exist`);
    seen.add(f);
    const base = posix.dirname(f);
    for (const spec of importsOf(read(f))) queue.push(posix.normalize(posix.join(base, spec)));
  }
  for (const f of js) assert.ok(seen.has(f), `${f} exists but nothing imports it (not reachable from index.html)`);
});

// The page preloads its whole module graph (<link rel="modulepreload">), so the
// browser fetches every module in parallel instead of discovering them one
// import level at a time. A module missing from that list still works — it is
// just fetched late — so nothing else would notice; and a stale entry is a
// wasted request (or a 404) on every load.
test('index.html preloads every app module, and nothing else', () => {
  const html = read('index.html');
  const { js } = appFiles(root);
  const preloaded = [...html.matchAll(/<link\b[^>]*rel=["']modulepreload["'][^>]*href=["']([^"']+)["']/g)]
    .map((m) => m[1].replace(/^\.\//, ''));
  for (const f of [...js, 'metrics.js'])
    assert.ok(preloaded.includes(f), `${f} is not preloaded — add <link rel="modulepreload" href="${f}"> to index.html`);
  for (const f of preloaded)
    assert.ok(existsSync(join(root, f)), `index.html preloads "${f}", which does not exist`);
});
