// ============================================================
// The app's source files, wherever they live
// ============================================================
// The app started as one self-contained index.html and is being split into
// css/*.css and js/**/*.js (see IMPLEMENTATION.md → "Split index.html into
// modules"). Every tool that reads the source — the dead-code and design-token
// checkers, the scale-measurement harness, the service-worker invariants — asks
// this module for the file list, so a moved rule or function is still seen.
//
// metrics.js is deliberately NOT included: it is the pure, unit-tested core,
// checked by its own tests, and the textual checkers would misread its many
// exported-but-only-tested helpers as dead.
// ============================================================

import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function walk(dir, ext) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, ext));
    else if (p.endsWith(ext)) out.push(p);
  }
  return out;
}

const rel = (root, p) => relative(root, p).split(sep).join('/');

/**
 * The app's source files, as repo-relative paths (forward slashes).
 * @param {string} [root]
 * @returns {{ html: string, css: string[], js: string[] }}
 */
export function appFiles(root = ROOT) {
  return {
    html: 'index.html',
    css: walk(join(root, 'css'), '.css').map((p) => rel(root, p)),
    js: walk(join(root, 'js'), '.js').map((p) => rel(root, p)),
  };
}

/** Every app file with its text: [{ path, kind: 'html'|'css'|'js', text }]. */
export function readAppFiles(root = ROOT) {
  const { html, css, js } = appFiles(root);
  return [
    { path: html, kind: 'html', text: readFileSync(join(root, html), 'utf8') },
    ...css.map((path) => ({ path, kind: 'css', text: readFileSync(join(root, path), 'utf8') })),
    ...js.map((path) => ({ path, kind: 'js', text: readFileSync(join(root, path), 'utf8') })),
  ];
}
