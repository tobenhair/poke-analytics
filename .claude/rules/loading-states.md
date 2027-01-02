---
paths:
  - "index.html"
  - "js/app.js"
  - "js/cloud/load.js"
  - "js/cloud/auth.js"
  - "js/cloud/demo.js"
---

# Data source banner and boot splash

### Where the numbers came from

`dataSource` is `'sample' | 'workbook' | 'cloud'`, and while it is `sample` the
`#data-source-banner` strip says so under the header on every tab. This exists
because the hardcoded fallback is *indistinguishable* from tracked data once
rendered — a silent `return` on a missing workbook made the whole page fiction.
Any new path that leaves the fallback on screen must call
`setDataSource('sample', why)` with a reason; any path that replaces it must
call `setDataSource('workbook'|'cloud')`.

Base rule that came out of it: **`[hidden] { display: none !important }`**. A
class that sets `display` beats the UA's `[hidden]` rule on specificity, so a
component can otherwise stay visible while claiming to be hidden.

**The boot splash hides the transient, not the honesty.** `dataSource` starts at
`sample` (the hardcoded fallback renders first), so for the split second before
the workbook/cloud data arrives the "sample data" banner would flicker in and
out — and the old `Loaded N products…` / `Auto-loaded pokemon_data.xlsx` status
pills read as noise. `#app-loader` (a `<body>`-level opaque logo splash, in the
markup so it covers the *first* paint; `z-index: 2000`, above the auth overlay
and demo page, below the missing-library guard) sits over all of it until the
initial data resolves. **`window.__hideAppLoader()`** — defined in a small
classic (non-module) inline script right after the splash, the same
buffer-then-drain pattern as the early error reporter — fades it out; the app
calls it at every terminal load state (`tryAutoLoad` **finally**,
`loadFromSupabase` success **and** the empty-account branch, `loadDemo` end), and
an **8s failsafe timeout** in that same script guarantees it never hangs even if
a load path throws. The two success status pills were removed with it (the splash
*is* the "loading → ready" signal now); the honest **sample-data banner stays** —
if a load genuinely falls back to sample, the splash clears to reveal it, no
longer a flicker but a real state. Reduced-motion stills the bar pulse and snaps
the fade. `tests/smoke.spec.mjs` pins show-on-first-paint → clear-on-ready.
The same flicker recurs on a *later* transition — **signing in from the demo**,
after the splash is already hidden: `setAuthedUI()` reveals the app on the still-
`sample` fallback for a beat before `loadFromSupabase()` swaps in the cloud data.
So **`window.__showAppLoader()`** (the counterpart in that inline script) re-shows
the splash, called at the top of the `uid !== sbLoadedUserId` branch of
`onAuthStateChange`; `loadFromSupabase()` (and every fallback it leads to) hides
it again when the real data lands, and `__showAppLoader` re-arms its own 8s
failsafe since the original has long since fired by sign-in time. It un-hides
while removing `--out` in the same tick, so the splash paints opaque with no
fade-in (a `display:none`→`flex` change doesn't run the opacity transition) and
nothing shows through. `tests/signed-in.spec.mjs` pins the sign-in re-show →
clear.
