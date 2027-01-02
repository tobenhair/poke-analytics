---
paths:
  - "index.html"
  - "js/cloud/demo.js"
  - "js/ui/tabs.js"
  - "js/ui/dialogs.js"
  - "css/pages.css"
---

# The demo page, Welcome tab and shared dialogs

### The pitch lives once — demo page vs Welcome tab

Two surfaces used to explain the app, and only one of them was reachable by the
people who needed it. The split is now by **role**, and the rule is that no
explanation exists in two places:

- **`#demo-page` is the pitch** — the only "what this is / how to read it"
  surface. Order is the argument: the question (`.hero-title`), then the three
  ideas needed to read an answer (`.steps`), then the animated "See how it reads
  a product" panel, then **"What a free account unlocks"**, then the sample rows.
  Prose goes here, not on Welcome. It is **deliberately slim**: a Where-to-start
  ranking teaser and a live news list were both tried and **removed** — the demo's
  job is the argument for signing in, not a second working app, so the concrete
  features live as the unlock grid below rather than as interactive widgets a
  logged-out visitor would poke at.
- **"What a free account unlocks" is the feature grid** (`.unlock-grid` /
  `.unlock-tile` + sprite icons) — the eight things an account buys: fair price,
  buy/avoid verdict, sell signals, price history, portfolio & P&L, transaction
  log, price alerts, and the **News feed**. Static markup, one standalone section
  — the concrete "why make an account". (This replaced the old locked
  Where-to-start lenses, whose `renderDemoStart()`/`demoPickCard()` and the
  `#news-modal` teaser were removed with them.) The `.signin-open` handler stays
  **delegated** (one document listener) so every sign-in button — the CTA, the
  header — opens the auth overlay.
- **The demo has an animated "See how it reads a product" panel** —
  `mountDemoVizzes()` injects three **sample** SVG charts (`scatterVizSVG` value
  vs age + fit, `fairPriceVizSVG` actual vs fair-price line, `momentumVizSVG`
  30-day diverging bars) into `#demo-viz-scatter/-fair/-momentum` and reveals them
  on scroll via its own IntersectionObserver (the tab-pane reveal handler doesn't
  cover `#demo-page`). The build is **CSS-driven**, gated on `.in-view` — the
  classes `viz-draw`/`viz-fade`/`viz-pop`/`viz-grow`/`viz-pulse` map to keyframes,
  timed per element by the inline `--d` custom property, with unhurried durations
  so each step reads — and every animation collapses under
  `prefers-reduced-motion` (elements shown in their final state). **The data
  is illustrative and every chart is badged `Sample`**, so no real product's fair
  price is shown (the demo honesty rule holds). Token-only (var() colours, scale
  font-sizes; chart-internal text uses SVG `font-size` attributes, not CSS, so the
  design-token check is satisfied). Layout/timing notes worth not re-learning:
  - The three charts sit in a **2-up grid** (`.demo-viz-grid` — scatter +
    fair-price side by side, momentum full-width; one column ≤720px).
  - **The build *replays on a loop* so a mid-scroll visitor still catches it.**
    The loop is **JS-driven, not CSS `infinite`**: `mountDemoVizzes()` arms a
    per-panel `setInterval` (`_vizTimer`, `VIZ_REPLAY_MS`) that removes `.in-view`,
    forces a reflow, and re-adds it — each iteration is a *finite* animation that
    resolves its `getAnimations()` finished promise, so it never hangs the a11y
    `settle()` helper the way an infinite CSS animation would (the same reason the
    attention `viz-pulse` runs a fixed iteration count, not `infinite`). The timer
    is **skipped under reduced motion** and **paused while the panel is
    off-screen** (cleared when the observer reports it non-intersecting). The
    reduced-motion `@media` block matches `.in-view` too (equal specificity to the
    play rules) so it genuinely wins and holds the finished charts static.
    `tests/signed-in.spec.mjs` asserts the timer is armed after reveal.
- **`#tab-welcome` is a signed-in landing** — where to go, and links to the same
  explanations. It must not grow a second pitch; if you find yourself writing
  what the app is *for* on this tab, it belongs on the demo page.
- **The "At a glance" KPI strip lives on Welcome, not Analysis.** The four-tile
  `.kpi-row` (Products Tracked · Top Score age-weighted · Best Value/Booster ·
  Newest Release) is a *dataset teaser*, not the answer — two of its tiles just
  restate the Where-to-start Safe/Value #1 — so it sits under the Welcome hero
  behind an **"At a glance"** `.section-eyebrow`, and Analysis has no KPI row above
  the Where-to-start shortlist, only the short sealed index. `updateKPIs()` fills the
  tiles **by id** (location-independent), so the move needed no wiring change;
  `kpi-total` is set separately from `analysisProducts().length`. The strip's
  `.kpi-intro` points at the shared **What the numbers mean** glossary (the
  `.glossary-open` button lower on the tab) rather than defining a term twice —
  keep it that way (shared-explanation rule). Don't restore a KPI row above the
  Analysis answer.
- **The explanations are shared dialogs.** `#method-modal` (the methodology —
  *How the numbers work*: the fair price and the sealed index) and `#glossary-modal` (every term) are opened by
  **class**, not id — `.method-open` / `.glossary-open` — precisely so a third
  caller costs nothing and no surface can define SV/Booster its own way.
  An opener about one section names it in `data-focus` (the index's *How it's
  built*); every other one starts at the top.
  `#fair-fit-note` on the board is one of the `.method-open` callers, and the
  page **footer** carries both as an app-wide trust surface (reachable from every
  tab, not just the demo/Welcome). `#method-modal` is the launch **methodology
  doc** (G4.1): beyond the fair-price fit + confidence it covers *Where the
  numbers come from* (the Cardmarket `(trend+avg)/2` box blend, the `avg30`
  all-cards Set Value, promo subtraction) and *Where it's weakest* (thin
  liquidity, the one-time US→EU Set-Value basis step, "not financial advice") —
  consolidated from README/ROADMAP, not re-authored. The footer also opens two
  more launch dialogs (same class-wired pattern): **`#privacy-modal`**
  (`.privacy-open`) — a plain-language privacy summary (what's stored + why,
  cookies/storage, EU hosting + Cloudflare backups, GDPR rights) — and
  **`#changelog-modal`** (`.changelog-open`, "What's new") seeded from ROADMAP →
  Done, with a best-effort-uptime + support line. Both carry a `[set a contact
  email]` placeholder and a DRAFT/`review-before-launch` HTML comment; the
  privacy copy is a starting point, not legal advice.
- **Signing in lands on the Welcome tab** — the signed-in landing (the
  where-to-go map; news is now its own tab, not a Welcome teaser), which is also
  the markup default
  (`tabbtn-welcome` is `active`/`aria-selected`), so first paint and post-login
  agree. It is wired in the `uid !== sbLoadedUserId` branch of
  `onAuthStateChange` on purpose: a token refresh fires that handler too, and
  switching tabs under a reading user would be a bug. It dispatches a **click**
  (`tabbtn-welcome`) rather than calling `activateTab()`, so the reveal-on-scroll
  handler (which listens for clicks) replays. (This reversed an earlier choice to
  land on Analysis; news lives on Welcome, so the landing shows it.)

**What the demo must not do: show a fair price or a verdict.** Both are read off
`linearFit()` across *every* product's age, and the anon RLS scope is three
release dates — a fit over that slice would render a number the signed-in board
contradicts. The page says so instead, and names it as what sign-in buys. If a
future change wants real fair prices there, the honest route is a
SECURITY&nbsp;DEFINER function returning only the fit coefficients
(`regr_slope`/`regr_intercept`/`regr_r2` over all products), not a client-side
fit on the visible rows.

**Nor does it show the sealed index.** Three releases aren't the market, so an
index over them would be a different number under the same name.

Two smaller things worth not re-learning: the demo's set tables carry
`tabindex="0"` on their `.table-wrap` (nothing inside is focusable, so without
it a keyboard user cannot scroll them on a phone), and `.glossary td` sets
`white-space: normal` to opt out of the board's global `tbody td { white-space:
nowrap }` — inherited, it ran every definition out of the dialog.
