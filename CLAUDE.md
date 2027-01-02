# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A single-page dashboard for tracking Pokémon TCG **sealed-product** (Booster Box / Elite Trainer Box / Booster Bundle) prices and deciding when to buy. The app is `index.html` (the markup), its stylesheet in `css/` (seven files, `<link>`ed in cascade order), its script in `js/` (native ES modules, entry `js/app.js`) plus `metrics.js`, the pure analytical core it imports. There is **no build step, no framework, and no bundler**; a Node-based dev-only test harness (unit + validator + Playwright) guards it in CI.

Repo contents:
- `index.html` — the markup, plus a few small classic scripts that must run before the modules (the Supabase config, the early error buffer, the boot splash) and the reveal-on-scroll and service-worker scripts.
- `js/` — the application, as native ES modules (no build step). **`js/app.js` is the entry** (`<script type="module" src="js/app.js">`) and the only module that runs anything; every other module only declares. See **Where the code lives** below for the file map and the rules that hold it together.
- `css/` — the stylesheet, split out of `index.html` **in its original order**: `tokens` (the one `:root`) → `base` → `components` → `features` → `responsive` → `pages` → `font-roles`. **The `<link>` order in `<head>` is the cascade order — don't reorder**; `pages.css` sits after `responsive.css` only because it did in the single stylesheet, and `font-roles.css` must stay last. Every file is in `sw.js`'s precached `SHELL` (bump `CACHE` when the list changes).
- `metrics.js` — the scoring/derivation math as pure functions (unit-tested).
- `pokemon_data.xlsx` — the tracked data workbook (auto-loaded at runtime).
- `README.md` — user-facing overview and data-file format.
- `docs/architecture.svg` — **start here.** One picture of the moving parts: the three data sources, start-up (`INIT`: every feature's `wire…()`, then the first render), the load path (`boot()` → `loadFromSupabase()`/`tryAutoLoad()` → `applyNewData()` → `renderAll()`, the render list, which runs `recomputeScores()` first), `metrics.js` as the shared pure core, the tabs, and the Supabase side jobs. `docs/architecture.mmd` is the editable Mermaid source it is rendered from — edit that, re-render, commit both.

## Where the code lives

Start-up, in `js/app.js`'s `INIT` block, is two steps: **wire every control once** (each feature's `wire…()`), then **render** (`renderAll()`). A data load re-runs only the second: `tryAutoLoad()` / `loadFromSupabase()` / `loadDemo()` → `applyNewData()` → `renderAll()`.

| File | What it holds |
|---|---|
| `js/app.js` | The entry. `INIT` (the wire calls, then the first render), **the render list** `renderAll()`, `applyNewData()`, `tryAutoLoad()` and `boot()`; plus the few helpers everything shares — `analysisProducts()`, `loosePackFor()`, `formatISO()`, the age fit (`recomputeFit()`, `fairPriceTrusted()`), the re-renders after a filter or currency change (`applyTypeFilter()`, `renderCurrencySensitive()`), `setDataSource()`, `setStatus()`, `populateCurrencySelect()`, `isNarrowViewport()`. |
| `metrics.js` | The scoring and derivation math, pure and unit-tested. |
| `js/core/` | Shared, feature-free: `state.js` (all mutable state), `sample-data.js` (the fallback dataset), `format.js` (`fmt`, `money`, `symFmt`, `escHtml`, `safeUrl`, `typeBadge`), `fx.js` (rates, `fetchFxRates(reportError)`), `palette.js` (`COLOR`, `alpha`, category colours, `COMPARE_PALETTE`/`COMPARE_CAP`), `overlays.js` (`openOverlay`/`closeOverlay`, `registerOverlayCloser`, and `wireOverlays()` — Escape, the focus trap and the backdrop click for every dialog), `sets.js` (`setLogoKey()`, the TCGdex logos). |
| `js/analysis/` | `filters.js` (scope facets, live counts, saved views, the age threshold), `selection.js` (the cross-filter selection), `overview.js` (Where to start + the Welcome KPI strip), `board.js` (the lens switch, the Value lens, the shared tree and Top-N), `lenses.js` (Relative + Momentum and their bar chart). |
| `js/charts/` | `time-axis.js` (the time x-axis and the range pills: `initRangePills()`, `registerRangeTarget()`), `compare.js` (§03/§04, `createCompareView()`), `market-index.js` (the sealed index at the top of Analysis), `scatter.js` (§02), `zoom.js` (the enlarged chart). |
| `js/drill/` | `drill.js` (the drill-down), `scenario.js` (its what-if). |
| `js/portfolio/` | `holdings.js`, `value-chart.js`, `balancer.js`, `ledger.js`, `alerts.js`. |
| `js/entry/data-entry.js` | Data Entry and the xlsx export. |
| `js/data/xlsx.js` | `parseXlsx()`. |
| `js/cloud/` | `client.js` (the config gate, SDK loader, paginated reads), `beacons.js` (errors + page views), `auth.js`, `news.js`, `load.js` (`loadFromSupabase()`), `save.js`, `backup.js`, `demo.js`. |
| `js/ui/` | `tabs.js` (the tab bar and the Welcome cards), `dialogs.js` (the method, glossary, privacy, what's-new and format-guide dialogs), `explainers.js` (the collapsible section explainers). |

The rules:

- **Only `app.js` runs code as it loads.** Every other module only declares, so a module may import from `app.js` and `app.js` from it — the cycle is harmless because a function declaration is usable as soon as the module graph links, and no module calls another while loading.
- **Each feature wires itself.** Its event listeners, and its registrations (`registerOverlayCloser`, `registerRangeTarget`), live in one exported `wire…()` in the feature's own module (`wireFilters()`, `wireBoard()`, `wireDrill()`, …; the comparison views have `cmpHist.wire()`). `INIT` calls each once. There are no inline `onclick=` attributes: markup and behaviour are separate.
- **A view that reads the data goes in the render list.** `renderAll()` is the one ordered list that start-up and `applyNewData()` both run, so a view in it renders on first load and after every data load — the old "wire it into both `INIT` and `applyNewData()`" rule is now structural. The scores and the age fit are its first steps, so no view can render before them. A re-render after a filter or currency change goes through `applyTypeFilter()` / `renderCurrencySensitive()`.
- **`core/` imports nothing from the features**; a feature hooks into core by registering.
- **State lives in `state`.** A module-level `let` can only be assigned inside its own module, so anything another module must change belongs in `js/core/state.js` (chart instances, timers and caches stay private to their own module, with a getter where another needs them).
- **Adding a module:** list it in `sw.js`'s `SHELL` (bump `CACHE`) and add a `<link rel="modulepreload">` for it in `index.html`; `repo-invariants.test.mjs` fails on either gap. The preloads let the browser fetch the whole graph in parallel instead of one import level at a time.

## Running / developing

The page `fetch()`es `pokemon_data.xlsx`, so it **must be served over HTTP** — opening `index.html` via `file://` blocks that request and it falls back to the hardcoded sample data. Serve the folder:

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

External libraries load from CDNs at runtime (no install step): **Chart.js 4.4.1**, **SheetJS/xlsx 0.18.5**, **chartjs-plugin-zoom 2.2.0** + **Hammer.js 2.0.8** (pan/zoom for the full-screen chart view only), and Google Fonts. An internet connection is required on first load; if the zoom libs fail to load the charts still render — only the in-dialog pan/zoom is lost.

The checks (all run in CI on every push/PR; details in `.claude/rules/checks-and-tools.md`):

```bash
npm run test:unit            # metrics, ingestion core, cross-file invariants
npm run validate             # the workbook matches the parseXlsx() contract
npm run check:dead-code      # unused CSS classes, ids, functions
npm run check:design-tokens  # colours / font sizes that bypass the tokens
npm run test:e2e             # Playwright: smoke, signed-in, a11y, FX, PWA
npm test                     # all five
```

If Playwright can't find its browser, set `PW_EXECUTABLE_PATH=/opt/pw-browsers/chromium`; don't install another one.

## Invariants that hold everywhere

The ones that break silently. Each is explained in the area rule named beside it.

- **`recomputeScores()` runs before any render**; a view that reads the data goes in `renderAll()` (`metrics`, `ui-architecture`).
- **No derived number ships without a unit test**; formulas live once, in `metrics.js` (`metrics`).
- **Loose packs are never ranked**: analytical pools start from `analysisProducts()` / `visibleProducts()`, not `products` (`ui-architecture`).
- **No fair-price claim when `fairPriceTrusted()` is false**, and none at all on the logged-out demo (`metrics`, `demo-and-welcome`).
- **RLS is the security boundary**; hiding a control is only cosmetic (`cloud`).
- **Large Supabase reads are paginated** with `fetchAllRows()`; a plain `select` is silently cut off at 1000 rows (`cloud`).
- **`histDates` is ascending** in every loader (`cloud`).
- **€ is the only stored and typed unit**; currency conversion is display-only, via `money()` (`portfolio`).
- **Don't rename element ids, JS-referenced classes or `:root` variables**; colours, sizes and spacing come from tokens (`design-system`).
- **Any path that leaves sample data on screen says so** via `setDataSource('sample', why)` (`loading-states`).
- **The Edge Functions mirror the Node libs** (`scripts/cardmarket-lib.mjs`, `scripts/news-lib.mjs`): change both together (`cardmarket`, `news`).

## Data model — two sources

There are **two** data sources; the workbook wins when it loads:

1. **Hardcoded fallback** in `js/core/sample-data.js`: `sampleProducts`, `sampleHistoricalData` and `sampleHistDates`, which `state.products` / `state.historicalData` / `state.histDates` start from. Used only if the workbook fails to load. Keep them mutually consistent if you touch the sample data.
2. **`pokemon_data.xlsx`** (the real data), auto-loaded by `tryAutoLoad()` and applied via `applyNewData()`. In Supabase mode this is only the offline fallback (loaded if cloud init fails); the drag-drop/browse upload UI has been removed, though `parseXlsx()`/`exportXlsx()` remain for the fallback and for exporting a backup.

The workbook has two required sheets — `Summary` (one row per product) and `Historical Data` (one row per product per snapshot) — plus an optional `Links` sheet (Cardmarket URLs). Exact column names are validated in `parseXlsx()` and documented in the in-app "Format Guide" modal and the README. `exportXlsx()` writes these sheets back out.

**To change the tracked data, edit the workbook — not the HTML.**

An **opt-in third source, Supabase** (cloud sync + auth), is active only when `window.SUPABASE_CONFIG.url` and `.anonKey` are both filled in. It feeds the same `applyNewData()` path through the same `deriveProducts()`. See `.claude/rules/cloud.md`.

## Area rules (`.claude/rules/`)

The detail for each area lives in a path-scoped rule file. Claude Code loads one automatically when a file matching its `paths:` is opened with Read, Edit or Write, in subagents too. **A search or a `sed` does not load it**, so open the file you are about to change, or read the rule directly. A rule may mention a section by name that lives in another rule; find it here.

| Rule | Covers |
|---|---|
| `metrics` | formulas, booster counts, momentum flags, fair price and its limits, data maturity |
| `ui-architecture` | tabs, state and render pattern, type/era scope, cross-filter selection, loose packs |
| `board` | the board tree, facets, three lenses, phone columns, the sealed index's place, Where to start |
| `charts` | time axis, range pills, line style, the enlarged view |
| `drill-down` | open order, set identity and logos, What-If, 30-day average |
| `portfolio` | holdings, sales, ledger, concentration, alerts, display currency |
| `demo-and-welcome` | the demo page, the Welcome tab, shared method/glossary/privacy dialogs |
| `loading-states` | the sample-data banner and the boot splash |
| `explainers` | collapsible section text, reveal-on-scroll |
| `accessibility` | tablist, dialogs, focus, labels, headings |
| `design-system` | ids and classes, icons, colour/type/font/spacing tokens |
| `cloud` | Supabase load/save, auth, RLS, error and page-view beacons, passwords |
| `cardmarket` | the three ingestion functions, guardrails, price lock |
| `news` | the news feed function and tab |
| `checks-and-tools` | what each test and script covers, and the traps in them |
| `deploy-and-backup` | the monthly loop, backups, the installable app |

**New detail goes in the area rule, not here.** This file is loaded into every session and every agent, so keep it under 220 lines. `tests/unit/agent-structure.test.mjs` fails if it grows past that, if a rule's path matches no file, or if an agent names a skill that doesn't exist.

## The agent team (`.claude/agents/`)

`/deliver <item>` runs one piece of work through the team: plan → build → review → verify. The main session leads it: it hands out the work, decides on findings, and is the only one that commits. Agents start cold and cost tokens, so use the team for work that spans areas or carries risk; do a small fix directly.

| Agent | Role | Edits |
|---|---|---|
| `planner` | turns an item into work packages with file ownership | nothing |
| `metrics-builder` | the analytical core and its tests | `metrics.js`, `tests/unit/metrics.test.mjs` |
| `data-builder` | workbook, loaders, Supabase, ingestion, backups | `js/data/`, `js/cloud/`, `js/core/sample-data.js`, `supabase/`, most of `scripts/` |
| `ui-builder` | markup, styles, views | `index.html`, `css/`, the other `js/` modules, `sw.js`, browser specs |
| `correctness-reviewer` | wrong numbers, broken loading, logic bugs | nothing |
| `design-reviewer` | design system, copy, accessibility | nothing |
| `security-reviewer` | RLS, Edge Functions, secrets, untrusted text | nothing |
| `verifier` | runs the checks, drives the page, finds stale docs | nothing |

## Design consistency (required)

This app has a deliberate, minimalist dark aesthetic, and it must stay that way. **Any time you add or change UI** (markup, CSS, a new section/view/component, a modal, table, cards, colours, or copy), follow the **`design-review` skill** (`.claude/skills/design-review/SKILL.md`): reuse the existing design tokens and components rather than inventing new ones, and actively question whether each new element earns its place and keeps the page easy to navigate. Load it before writing UI code and review the result against its checklist before committing. Don't let the design quietly drift — when in doubt, less.

## Skills (load the relevant one before you change that area)

Project skills live in `.claude/skills/`. Each encodes the invariants and
failure modes for one area — load the matching one *before* editing, and run its
checklist before committing:

- **`design-review`** — any UI change (markup, CSS, components, copy).
- **`data-integrity`** — the workbook, `parseXlsx`/`exportXlsx`, the hardcoded
  fallback, or the Supabase schema/RLS. Keeps the loading contract from silently
  breaking.
- **`metrics-review`** — the scoring math, booster constants,
  `recomputeScores`/`deriveProducts`, or any render function. Guards number
  correctness and the recompute-before-render ordering invariant.
- **`verify-app`** — before committing any change: how to actually verify here
  (serve over HTTP, `npm test`, exercise the tabs by hand). The pure math *is*
  unit-tested; everything else — rendering, wiring, loading — is only proven by
  running the page.

## Documentation (required)

The project has grown past what one file's comments can carry, so documentation
is part of the definition of done: **a change ships with its documentation in
the same commit/PR — and no document may keep claiming something the code no
longer does.** (This is the docs counterpart of the metrics rule "no derived
number ships without a test"; the `verify-app` pre-commit bar checks it.)

Each document has one audience — update the ones your change touches:

| Document | Audience | Update when… |
|---|---|---|
| `README.md` | users & visitors | user-visible behaviour, workflow, project layout, the checks |
| `SUPABASE.md` | the maintainer operating the cloud setup | schema, RLS, email jobs, anything run in the Supabase dashboard |
| `CLAUDE.md` (this file) | every session and agent | the file map, an invariant that holds everywhere, a new area rule or agent |
| `.claude/rules/*` | whoever edits that area | that area's behaviour, invariants, notable functions. New files: check the rule's `paths:` covers them |
| `.claude/agents/*` | the agent team | an agent's role, file ownership or output changes |
| `ROADMAP.md` | product direction | an item ships (condense into **Done**) or the plan changes |
| `IMPLEMENTATION.md` | the contributor executing the backlog | an item's plan changes; delete an item's section when it ships |
| `.claude/skills/*` | the pre-commit guard checklists | an invariant, check, or fact in that skill's area changes |
| `docs/visual-design-review.md` | whoever touches styling | the visual system drifts or is reconciled — audits the build against `design-review`'s declared tokens/fonts/components. A dated snapshot: supersede, don't patch |
| `docs/ux-expert-review.md` | whoever picks up an accessibility/design item | the authoritative UX document — WCAG 2.2 conformance, heuristics, cognitive walkthrough. Supersedes and corrects `ux-assessment.md`. A dated snapshot: supersede it, don't patch it |
| `docs/ux-assessment.md` | historical | the earlier journey/density pass; kept for its density measurements, but where the two disagree the expert review wins |
| `docs/architecture.mmd` | anyone orienting in the codebase | the load path, a data source, or the module/tab structure changes — edit the `.mmd`, re-render the `.svg`, commit both |
| Code comments | the implementer reading the code | constraints the code itself can't show |
