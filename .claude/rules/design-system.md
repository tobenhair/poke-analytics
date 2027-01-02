---
paths:
  - "index.html"
  - "css/**"
  - "js/analysis/**"
  - "js/charts/**"
  - "js/drill/**"
  - "js/portfolio/**"
  - "js/entry/**"
  - "js/ui/**"
---

# Editing invariants: ids, icons, tokens, spacing

## Editing invariants

The markup is `index.html` and the JS (in `js/`) builds DOM from string templates against its ids and classes, so:

- **Preserve element IDs and JS-referenced class names** (e.g. `product-tbody`, `overview-deals`, `start-lens`, `relval-tbody`, `momentum-tbody`, the `#*-chart` canvases, `.entry-input`, `.url-cell`, `.type-BOX/ETB/BUNDLE/COLLECTION/PACK`, `.pill`, `.tab-btn`/`.tab-pane`). Renaming them silently breaks rendering.
- **Preserve the CSS variable names** in `:root` (`css/tokens.css`; `--bg`, `--accent`, `--muted`, …) — inline styles throughout the markup reference them.
- **Icons come from the sprite**, not from emoji: one inline `<svg class="sprite">`
  of `<symbol id="i-…">` near the top of `<body>`, used as
  `<svg class="icon" aria-hidden="true"><use href="#i-bell"/></svg>`. Paths are
  stroke-only on `currentColor` so an icon inherits the colour of its label —
  that is what lets the active tab's icon go dark on gold. Adding one means
  adding a symbol, not a literal `<path>` at the call site. An icon that carries
  meaning alone needs `role="img"` + `aria-label` on its wrapper. Emoji survive
  in three places on purpose: Chart.js tooltips (canvas text), status strings
  written with `textContent`, and typographic ✓/✕/⚠ glyphs.
- **Colours and font sizes come from tokens, everywhere** — including the chart
  JavaScript, which resolves them at runtime into `COLOR` (and derives every
  fill from the same hue via `alpha()`, so a fill can't drift from its line).
  Type is an 11-step scale, `--text-2xs` … `--display-xl`; radii are
  `--radius-pill` / `--radius-sm` / `--radius` (the panel corner). Adding a
  literal instead fails `npm run check:design-tokens`.
- **Fonts come from role tokens, and the roles carry meaning.** Three faces:
  `--font-display` (Bebas Neue) for display headings, `--font-mono` (DM Mono) for
  **data** — figures, prices, %, ×, scores, the compact `.type-badge` tags,
  code/filenames, chart axes — and `--font-ui` (DM Sans) for **words** — body copy
  plus descriptive UI text (labels, eyebrows, sub-lines, hints, verdicts, control
  chrome). The rule is **words are `--font-ui`, numbers are `--font-mono`** — the
  "less technical" split (DM Mono also rendered rough at ~10px label sizes). Its
  reach is **one grouped rule at the end of the stylesheet** (`css/font-roles.css`, loaded last; search *"Font role:
  descriptive UI text"*): a surface uses the sans face iff it is listed there, so
  a figure can never accidentally lose its monospace and tuning the reach is
  adding/removing a selector. `check:design-tokens` guards colours and font-sizes,
  not font-family, so this split is a review-time invariant, not a scripted one.
- **Vertical rhythm is one token, `--section-gap`** (40px desktop, 30px on a
  phone via the 680px block). Every top-level section's content block sets its
  `margin-bottom` to it, so the gap between sections is identical on all four
  tabs and the demo page — edited in one place. Before this, the gap was
  per-surface and inconsistent (Analysis 44, Welcome 36–40, the demo 18, and
  Portfolio had no rule at all, so its panels nearly touched the next heading).
  A new section reuses the token; don't reintroduce a bespoke section margin.
- **Horizontal padding is two tokens, `--pad-x` / `--pad-x-tile`** (the x-axis
  companion to `--section-gap`). `--pad-x` (16px desktop, 12px phone) is the side
  padding of a section's content block that holds content directly (panel header,
  prose lead, chart panel, editor, pick row, welcome/step card, advisory strip);
  `--pad-x-tile` (12px both) is the side padding of a nested tile/card **and** of
  the grid container wrapping a row of them (`.portfolio-summary`,
  `.holding-grid`, `.balancer-grid`, `.portfolio-tile`, `.holding-card`,
  `.kpi`'s top rule inset). Both step down in the 680px block. Before this, side
  padding was per-surface (24/26px on section blocks, another 18px on the tiles
  inside them), so a value sat ~42px from the panel edge — bulky, worst on a
  phone; the tokens collapse the doubled portfolio gutter to one 12px inset (24px
  edge-to-value). Only the **horizontal** half of a `padding` shorthand comes
  from these tokens (`padding: 20px var(--pad-x)`) — vertical padding was left
  unchanged. A new surface reuses the token; don't hand-type a fresh 24px side
  padding, and pick `--pad-x-tile` when a surface nests inside another padded one.
- The All Products table's `.table-wrap` is a capped-height (`70vh`) scroll area with a sticky header; other tables use different wrappers. A `.table-wrap` with **no focusable content inside** needs `tabindex="0"` or it cannot be scrolled by keyboard (the board's Relative and Momentum lens wraps carry it; the Value lens doesn't need it — its rows have `.row-open` buttons).
