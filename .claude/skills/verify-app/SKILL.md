---
name: verify-app
description: Use before committing any change to index.html, metrics.js, or the data — "it looks right" isn't verification. Defines how to actually check a change in this specific app: serve over HTTP (never file://), run the CI checks locally (unit + validate + e2e), exercise the real UI, and confirm the docs are in sync per CLAUDE.md's documentation rule. Load after making a change and before you commit or push.
---

# Verify the app — how QA works here

The app is framework-free — `index.html`, `css/` and the `js/` modules (entry
`js/app.js`); the pure math lives in
`metrics.js` and **is** unit-tested, but everything else — rendering, wiring,
data loading — is verified by actually running the page. Don't confuse "the
code reads correctly" with "the app works." Actually run it.

## Non-negotiable: serve over HTTP

The page `fetch()`es `pokemon_data.xlsx`, so opening `index.html` via `file://`
**blocks that request** and the app silently falls back to hardcoded sample
data. Always:

```bash
python3 -m http.server 8000   # then open http://localhost:8000
```

If you're "testing" over `file://`, you're testing the fallback, not your
change.

## The five automated checks (run all)

```bash
npm run test:unit   # metrics.js: every derived number, as pure-function tests
                    # + cross-file invariants (repo-invariants.test.mjs)
npm run validate    # workbook matches the parseXlsx()/deriveProducts() contract
                    # (+ advisory data-quality warnings — read them)
npm run check:dead-code  # unused CSS classes, element IDs, functions
npm run check:design-tokens  # colours and font sizes that bypass the tokens
npm run test:e2e    # Playwright: static smoke, signed-in surface, accessibility
npm test            # all five
```

- The unit suite guards the numbers themselves — the app imports the same
  `metrics.js`, so these assertions cover the live page, not a copy. It also
  guards facts stated in two files at once (the admin UUID in `schema.sql` vs
  `SUPABASE_CONFIG`), where drift is otherwise silent.
- Every e2e spec is hermetic (`tests/local-cdn.mjs` serves Chart.js/SheetJS
  from `node_modules`), so they pass offline. If they fail on a *network*
  error, that is a real regression in the routing helper, not a flake.
- If Playwright reports **"Executable doesn't exist at …chromium_headless_shell-<n>"**,
  the environment ships a different Chromium build than the installed
  `@playwright/test` expects. Don't run `playwright install` in a sandbox that
  pre-installs browsers — use the config's escape hatch:
  `PW_EXECUTABLE_PATH=/opt/pw-browsers/chromium npm test` (adjust the path).
- `validate` catches a malformed workbook before it silently degrades the live
  page. Run it after any data or contract change.
- The e2e specs are the backstop for "a tab stopped rendering" bugs (e.g. a
  render function left out of the render list `renderAll()`, or a missed
  `recomputeScores()`) and for the Supabase surface (gating, pivot, auto-save
  payloads) via the fake SDK — no cloud credentials needed for either.
- `tests/a11y.spec.mjs` is the conformance gate: axe (serious/critical only) on
  every tab, plus keyboard operation of the board drill-down, the dialog focus
  trap, the tab list, the focus ring on every tab stop, 320px reflow, the 24px
  tap-target minimum (measured with a dialog open), and the phone board's
  column priority — with a companion case asserting the *desktop* board still
  shows every column, so a responsive rule can't leak upward. **If
  you add UI, expect this one to catch an unlabelled input or a `<div>` you
  should have made a `<button>`.** If it reports colour-contrast failures that
  you cannot reproduce by eye, read the comment at the top of the file before
  believing them — sampling mid-animation invents them.

These also run in CI (`.github/workflows/ci.yml`) on every push/PR — but run
them locally *before* pushing.

## Then exercise it by hand

Automated checks don't judge whether it looks or behaves right. In the browser:

1. **Data actually loaded** — a known value from `pokemon_data.xlsx` appears
   (not the sample fallback). Check the browser console for errors.
2. **All the tabs** — Welcome, Analysis, and (signed in) Portfolio and Data
   Entry: each renders, charts draw, tables populate. Signing in lands on
   Welcome.
   With cloud sync configured, check the **logged-out demo page** too — it is a
   separate surface (`#demo-page`), not a tab, and nothing about it is exercised
   by loading the app signed in.
3. **The affected view specifically** — drive the exact flow you changed
   (sort, filter, slider, selector, export), not just page load.
4. **Interactions** — age-threshold slider re-ranks; scenario sliders update;
   Data Entry → Export updated `.xlsx` round-trips back in cleanly.
5. **Dependencies** — Chart.js and SheetJS load from CDNs; a blocked CDN shows
   the "required library" guard, not a silently broken page.

## If the change is UI, or data, or metrics

Layer the specialised skill on top of this one:

- **UI / markup / CSS / copy** → `design-review`.
- **Workbook / parser / fallback / Supabase** → `data-integrity`.
- **Scoring math / booster constants / render wiring** → `metrics-review`.

## The bar before committing

1. Green `npm test`.
2. You loaded the served page and drove the actual flow you changed and watched
   it work. If you couldn't run it, say so explicitly rather than implying it
   was verified.
3. **Docs in sync** — the documentation rule in `CLAUDE.md` ("Documentation
   (required)") is satisfied: every document whose area your change touches is
   updated in the same commit, and no doc now claims something the code no
   longer does.
