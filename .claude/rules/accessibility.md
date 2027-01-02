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
  - "js/core/overlays.js"
  - "js/cloud/auth.js"
  - "tests/a11y.spec.mjs"
---

# Accessibility structure

### Accessibility structure (don't undo it)

The July 2026 conformance pass made the page operable without a mouse; the
pieces are load-bearing and `tests/a11y.spec.mjs` fails if they are removed:

- **The tab bar is an ARIA tablist.** `.tab-bar` carries `role="tablist"`, each
  button `role="tab"` + `aria-selected` + `aria-controls`, each pane
  `role="tabpanel"`. `activateTab()` maintains a **roving tabindex** (only the
  selected tab is a tab stop; ←/→/Home/End move between the *visible* ones).
  The wiring is scoped to **`.tab-bar .tab-btn`** on purpose: two CTA buttons on
  the Welcome tab reuse `.tab-btn` for styling, have no `data-tab`, and merely
  forward a click — the old unscoped listener threw on them and blanked the tab
  state.
- **Account actions live in a profile menu** (`#profile-btn` → `#profile-menu`),
  not spread across the header — the signed-in email + *Change password* +
  *Sign out* row overflowed a phone (clipped off the right edge). The trigger is
  now an **icon-only** button (`.icon-btn`, the `#i-user` glyph, `aria-label`
  "Account menu"), sitting in a compact `.header-controls` row beside the
  **symbol-only currency picker** (`#display-currency` shows just `€`/`$`/`£`/`kr`
  — `populateCurrencySelect()` sets the option text to the symbol; the select's
  `aria-label` carries the meaning). It's a
  **disclosure, not a modal**: `wireProfileMenu()` (inside `wireAuthControls()`)
  toggles `aria-expanded`, moves focus into the menu on open, and closes on
  Escape (focus returns to the trigger) / an outside click / choosing an item.
  The email span and both action buttons keep their ids (`#auth-user-email`,
  `#change-pw-btn`, `#auth-signout-btn`), so their existing wiring is untouched.
  **Load-bearing z-index:** `.fade-in` ends on `transform: translateY(0)` (fill
  `both`), so the header is a persistent stacking context; it carries
  `z-index: 60` **so the menu can drop over the sticky `.tab-bar` (z-index 50)**
  instead of painting behind it. Don't remove it. `tests/signed-in.spec.mjs`
  pins the open/close/focus behaviour and that the phone header no longer scrolls
  sideways.
- **Board rows open the drill-down from a real `<button>`** (`.row-open`, wrapped
  in `.pn-head` inside the product-name cell), not from `tabindex` on the `<tr>`:
  `role="button"` on a row would strip the table's row semantics. The row's own
  click handler stays for the mouse; the button's handler calls
  `stopPropagation()` so the drill-down isn't built twice. `.pn-head` is a
  nowrap flex line with `min-width: 0` — without it the cell's `text-overflow`
  cannot ellipsis *part* of an inline-block, and a long name beside a buy/alert flag
  disappears entirely.

- **The dialog's `.modal` is its own compositing layer (`transform:
  translateZ(0)`).** The overlay behind it is `backdrop-filter`-blurred; without
  the layer promotion the blurred backdrop re-samples on every scroll frame of
  the scrollable `.modal`, which reads as the background flickering while you
  scroll inside the dialog. Don't remove it.
- **Every `.modal-overlay` is a real dialog.** Markup carries
  `role="dialog"`/`aria-modal`/`aria-labelledby`; behaviour comes from the shared
  `openOverlay(id, focusSelector)` / `closeOverlay(id)` helpers plus one global
  keydown handler that traps Tab in the topmost open overlay and dismisses it on
  Escape. `OVERLAY_CLOSERS` maps an overlay to a closer that does more than drop
  the class (the drill-down destroys its charts; `chart-zoom-modal` destroys its
  cloned chart). Open an overlay through the helpers, never with a bare
  `classList.add('open')` — that skips focus-in, the trap and focus return.

- **Headings and landmarks.** `.section-eyebrow` is an `<h2>`, `.panel-title` an
  `<h3>`, and the panes sit inside one `<main>`. The classes still carry the
  whole look (they reset the UA `font-weight`/`margin`), so keep using the class
  when adding a section — but keep the element a heading.
- **Names and non-colour cues.** Every input/select has a label or `aria-label`
  (the Data Entry grid builds `"<product> — new price"` from its row data); the
  buy-signal and alert icons carry `role="img"` + `aria-label` on their wrapper; the board's trend arrow ships a `.sr-only`
  word beside it. A new control with no visible label needs an `aria-label`.
- **One focus rule** covers everything focusable (`a/button/input/select/
  textarea/[tabindex]:focus-visible`), written as a type+pseudo-class list so it
  beats the class rules that set `outline: none`. Don't use `transition: all` on
  a control — it animates the ring's width from 0, so the indicator arrives
  ~250 ms late.
