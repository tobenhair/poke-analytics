// Collapsible section explainers: every .section-desc / .kpi-intro gets a
// toggle (hidden, never removed), collapsed by default, remembered in
// localStorage.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

// Every analysis section carries a .section-desc explaining what it shows —
// invaluable on first read, pure scroll cost forever after. Measured on a
// phone: 1,478px, 17.7% of the page, ~1.9 screenfuls before the board.
//
// The text is only ever *hidden*, never removed, so a first-time visitor and a
// screen reader can still get to it; each block gains a toggle, and one control
// in the header does all of them at once. The choice persists in localStorage.
// They start collapsed at every width: the explainers are reference material,
// read once, and the page is what someone came for.
//
// Toggles are built here rather than written into the markup: there are 14
// blocks and the button is pure chrome, so generating it keeps the HTML about
// the content. The class names are written as literals below, so the dead-code
// checker still sees them — no CONSTRUCTED allowlist entry needed.
// Declared above INIT on purpose: INIT runs inline at module evaluation and
// calls initSectionDescriptions(), so these module-level consts must already
// be initialised — below INIT they are in the temporal dead zone and the call
// throws, taking the rest of INIT's wiring with it.
const DESC_KEY = 'sta-desc-collapsed';
const DESC_SEL = '#tab-analysis .section-desc, #tab-analysis .kpi-intro, #tab-portfolio .section-desc';
// Section ids are positional (desc-0, desc-1, …). The blocks are static markup,
// so the order is stable between loads; inserting a new section mid-page shifts
// the ids after it, which at worst means a remembered choice lands on the
// neighbouring section once.
const descId = i => 'desc-' + i;
function readCollapsedDescs() {
  try {
    const raw = JSON.parse(localStorage.getItem(DESC_KEY) || 'null');
    return Array.isArray(raw) ? new Set(raw) : null;   // null = nothing stored yet
  } catch {
    return null;   // private mode / corrupt value — fall back to the default
  }
}
function saveCollapsedDescs(set) {
  try { localStorage.setItem(DESC_KEY, JSON.stringify([...set])); } catch { /* non-fatal */ }
}
// The section this block explains, for the toggle's accessible name — the
// eyebrow immediately above it, if there is one.
function descSectionName(desc) {
  let prev = desc.previousElementSibling;
  for (let hops = 0; prev && hops < 2; hops++, prev = prev.previousElementSibling) {
    if (prev.classList.contains('section-eyebrow')) return prev.textContent.trim();
  }
  return '';
}
export function initSectionDescriptions() {
  const descs = [...document.querySelectorAll(DESC_SEL)];
  if (!descs.length) return;
  const descToggles = [];

  // Collapsed is the default at every width — the page is a decision tool, and
  // the explainers are reference material you need once. A first-time visitor
  // still sees the ⓘ standing in for each one, plus "Show explanations" in the
  // header. A stored choice always wins over the default.
  const stored = readCollapsedDescs();
  const collapsed = stored || new Set(descs.map((_, i) => descId(i)));

  const allBtn = document.getElementById('desc-toggle-all');

  function paint() {
    descs.forEach((desc, i) => {
      const id = descId(i);
      const isOpen = !collapsed.has(id);
      const btn = descToggles[i];
      // Expanded, the toggle rides at the end of the paragraph's last line, so
      // showing the text costs no extra height — a button on its own row for
      // each of 14 blocks added ~550px to the page, which is the very thing
      // this feature exists to remove. Collapsed, it moves out and becomes the
      // ⓘ affordance standing in for the text. Move before hiding: a button
      // still inside a hidden <p> would disappear with it.
      if (isOpen) desc.append(btn); else desc.after(btn);
      desc.hidden = !isOpen;
      btn.classList.toggle('inline', isOpen);
      btn.setAttribute('aria-expanded', String(isOpen));
      // Visible text is the start of the accessible name (WCAG 2.5.3), with
      // the section appended so 14 identical buttons stay tellable apart.
      const label = isOpen ? 'Hide explanation' : 'What this section shows';
      const section = descSectionName(desc);
      // The icon marks the collapsed state; expanded, the words are enough.
      const mark = isOpen ? '' : '<svg class="icon" aria-hidden="true"><use href="#i-info"/></svg>';
      btn.innerHTML = mark + label;
      btn.setAttribute('aria-label', section ? `${label} — ${section}` : label);
    });
    if (allBtn) {
      const allHidden = collapsed.size === descs.length;
      allBtn.textContent = allHidden ? 'Show explanations' : 'Hide explanations';
      allBtn.setAttribute('aria-pressed', String(allHidden));
    }
  }

  descs.forEach((desc, i) => {
    const id = descId(i);
    desc.id = id;
    desc.classList.add('has-toggle');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'desc-toggle';
    btn.setAttribute('aria-controls', id);
    descToggles.push(btn);
    btn.addEventListener('click', () => {
      if (collapsed.has(id)) collapsed.delete(id); else collapsed.add(id);
      saveCollapsedDescs(collapsed);
      paint();
    });
    desc.after(btn);
  });

  if (allBtn) {
    allBtn.addEventListener('click', () => {
      const allHidden = collapsed.size === descs.length;
      collapsed.clear();
      if (!allHidden) descs.forEach((_, i) => collapsed.add(descId(i)));
      saveCollapsedDescs(collapsed);
      paint();
    });
  }

  paint();
}
