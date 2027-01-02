---
paths:
  - "index.html"
  - "js/ui/explainers.js"
---

# Collapsible explainers and reveal-on-scroll

### Collapsible explainers

`initSectionDescriptions()` gives every `.section-desc`/`.kpi-intro` on the
Analysis and Portfolio tabs a toggle, plus one global control
(`#desc-toggle-all`) in the Analysis header. Things that are load-bearing:

- **The text is hidden (`hidden`), never removed** — a first-time visitor and a
  screen reader must still be able to read it.
- **The toggle is `.inline` (inside the `<p>`) when expanded** and moves out
  when collapsed. This is not decoration: 14 buttons on their own rows added
  ~550px to the page, which is exactly the cost the feature exists to remove.
  Move the button *before* hiding the paragraph — one still inside it would
  vanish with it.
- **On desktop the inline toggle is `opacity: 0` until hover or focus** — once
  the text is showing, "Hide explanation" needn't be in view at all times. It
  stays opacity (not `display`) so it remains focusable and announced, and the
  header's always-visible control means the function is never undiscoverable.
  The `:focus` reveal is `transition: none` on purpose: a 200ms fade means the
  control is invisible at the moment focus lands, the same defect as animating
  a focus ring in.
- **Collapsed is the default at every width** — the explainers are reference
  material, read once, and the page is what someone came for. A stored choice
  always wins over the default; it persists in `localStorage` under
  `sta-desc-collapsed` as an array of positional ids (`desc-0`…). Positional means inserting a section mid-page shifts the ids
  after it; the worst case is a remembered choice landing on a neighbour once.
- **The toggles are excluded from the reveal-on-scroll targets** (they are
  direct children of the pane, so they matched by default). A collapsed
  toggle *is* the section's only visible affordance — fading it in separately
  would hide it. Relatedly, `.rv:focus-within` reveals a section instantly:
  Tab scrolls a below-the-fold control into view but the IntersectionObserver
  fires a frame later, so focus could otherwise land on something mid-fade.
- **It lives in `js/ui/explainers.js`**, which only declares. (A `const` written
  in `js/app.js` itself must still sit above `INIT`, or `INIT` meets it in the
  temporal dead zone.)

A separate script near the end of `<body>` drives **reveal-on-scroll animations** via IntersectionObserver (`.rv` → `.rv-in`), replayed when a tab becomes active. It is a progressive enhancement — if IntersectionObserver is unavailable, nothing is hidden.
