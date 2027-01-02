// ============================================================
// The .claude/ structure: path-scoped rules, agents, skills
// ============================================================
// Every failure here is silent in use. A rule whose path matches no file never
// loads; an agent that preloads a renamed skill starts without it; and nobody
// notices CLAUDE.md growing back to the size that made the split necessary.
// ============================================================

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const mdIn = (dir) => readdirSync(join(root, dir)).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));

const SKIP = new Set(['node_modules', '.git', 'playwright-report', 'test-results']);
function walk(dir = '') {
  return readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    if (SKIP.has(e.name)) return [];
    const p = dir ? `${dir}/${e.name}` : e.name;
    return e.isDirectory() ? walk(p) : [p];
  });
}

// The frontmatter these files use: `key: value`, and `key:` with a dashed list.
function frontmatter(file) {
  const block = read(file).match(/^---\n([\s\S]*?)\n---\n/)?.[1];
  assert.ok(block, `${file} has no frontmatter starting on line 1`);
  const out = {};
  let key = null;
  for (const line of block.split('\n')) {
    const item = line.match(/^\s+- "?(.*?)"?$/);
    if (item) { out[key].push(item[1]); continue; }
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    assert.ok(kv, `${file}: unexpected frontmatter line "${line}"`);
    key = kv[1];
    out[key] = kv[2] || [];
  }
  return out;
}

// Supports what the rules use: `*` within a folder, a trailing or inner `**`.
const globToRegex = (glob) => new RegExp('^' + glob
  .replace(/[.+^${}()|[\]\\]/g, '\\$&')
  .replace(/\*\*|\*/g, (m) => (m === '**' ? '.*' : '[^/]*')) + '$');

const rules = mdIn('.claude/rules');
const agents = mdIn('.claude/agents');
const files = walk();

test('every path in every area rule matches at least one file', () => {
  for (const r of rules) {
    const { paths } = frontmatter(`.claude/rules/${r}.md`);
    assert.ok(Array.isArray(paths) && paths.length,
      `.claude/rules/${r}.md has no paths — it would load into every session`);
    for (const glob of paths)
      assert.ok(files.some((f) => globToRegex(glob).test(f)),
        `.claude/rules/${r}.md: "${glob}" matches no file, so that part of the rule never loads`);
  }
});

test('every app module is covered by an area rule', () => {
  // js/core/palette.js and sample-data.js are documented in CLAUDE.md itself.
  const exempt = new Set(['js/core/palette.js', 'js/core/sample-data.js']);
  const globs = rules.flatMap((r) => frontmatter(`.claude/rules/${r}.md`).paths).map(globToRegex);
  for (const f of files.filter((f) => /^(js|css|supabase)\//.test(f) && !exempt.has(f)))
    assert.ok(globs.some((g) => g.test(f)), `${f} is covered by no rule in .claude/rules/ — add it to one rule's paths`);
});

test('CLAUDE.md indexes every rule and agent, and stays short', () => {
  const md = read('CLAUDE.md');
  for (const n of [...rules, ...agents])
    assert.ok(md.includes(`| \`${n}\` |`), `CLAUDE.md has no table row for "${n}"`);
  const lines = md.split('\n').length;
  assert.ok(lines <= 220, `CLAUDE.md is ${lines} lines. It loads into every session and agent: move detail to .claude/rules/`);
  assert.ok(md.length <= 24000, `CLAUDE.md is ${md.length} characters (limit 24000): move detail to .claude/rules/`);
});

test('agents are well-formed, and the skills they preload exist', () => {
  for (const a of agents) {
    const fm = frontmatter(`.claude/agents/${a}.md`);
    assert.equal(fm.name, a, `.claude/agents/${a}.md: name should match the file name`);
    assert.ok(fm.description?.length, `${a} has no description`);
    assert.ok(fm.tools?.length, `${a} lists no tools — it would inherit all of them`);
    for (const s of fm.skills ?? [])
      assert.ok(existsSync(join(root, `.claude/skills/${s}/SKILL.md`)), `${a} preloads the skill "${s}", which does not exist`);
  }
});

test('only the builders can edit files', () => {
  for (const a of agents) {
    const tools = frontmatter(`.claude/agents/${a}.md`).tools.split(/,\s*/);
    assert.equal(tools.some((t) => t === 'Edit' || t === 'Write'), a.endsWith('-builder'),
      `${a}: the builders have Edit and Write; the planner, reviewers and verifier do not`);
  }
});

test('the deliver skill uses every agent', () => {
  const skill = read('.claude/skills/deliver/SKILL.md');
  for (const a of agents) assert.ok(skill.includes(`\`${a}\``), `/deliver never mentions the "${a}" agent`);
});
