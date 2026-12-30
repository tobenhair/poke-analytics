// Set identity: the set key a product belongs to (its name with the SKU suffix
// stripped — the board tree, the Set facet and the loose-pack lookup group by
// it), and the TCGdex set-logo map, fetched lazily and best-effort.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

// ── Set logos (TCGdex) ──
// A name→logo-base-URL map, fetched once (lazily, on the first drill-down) from
// the free TCGdex API and cached for the session. Best-effort: any failure —
// offline, blocked egress, CORS, an unmatched set — falls back silently to the
// text title (never a broken image). Logos are shown for identification /
// informational purposes only; attribution + the non-affiliation notice live in
// the page footer.
const TCGDEX_SETS_URL = 'https://api.tcgdex.net/v2/en/sets';
const normSetName = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
let setLogoMap = null;      // normalised set name → logo base URL (append .png)
let setLogoPromise = null;
export function ensureSetLogos() {
  if (setLogoMap) return Promise.resolve(setLogoMap);
  if (setLogoPromise) return setLogoPromise;
  setLogoPromise = (async () => {
    const map = {};
    try {
      const res = await fetch(TCGDEX_SETS_URL, { headers: { Accept: 'application/json' } });
      if (res.ok) {
        for (const s of await res.json()) {
          if (s && s.name && s.logo) map[normSetName(s.name)] = s.logo;
        }
      }
    } catch (_) { /* offline / blocked / CORS — text title is the fallback */ }
    setLogoMap = map;
    return map;
  })();
  return setLogoPromise;
}
// The set name is derived from the product's *own* name (SKU suffix stripped),
// not from a release-date grouping: twin sets that share a release date (Black
// Bolt / White Flare) would otherwise be merged into one mislabelled group and
// match no logo. Any set whose name differs from TCGdex's — or that TCGdex
// hasn't added yet — is pinned in SET_LOGO_ALIASES (normalised app set name →
// normalised TCGdex set name), the one place to fix a future mismatch.
// Strips a trailing *sequence* of SKU tokens, not just one: a "Booster Bundle
// Display" SKU is two tokens (Booster Bundle + Display), so a single-token strip
// left "… Booster Bundle" and matched no set logo (and split the Display product
// into its own board set-group). The (?:…)+ repetition peels every trailing
// token — longer variants first so "Booster Bundle" wins over "Bundle".
export const SET_LOGO_SKU_RE = /(?:\s+(?:Elite Trainer Box|Booster Box|Booster Bundle|Booster Pack|Booster Display|ETB|Bundle|Display|Box|Pack))+\s*$/i;
const SET_LOGO_ALIASES = {
  // 'appnormalisedsetname': 'tcgdexnormalisedsetname',
};
export function setLogoKey(productName) {
  const key = normSetName(productName.replace(SET_LOGO_SKU_RE, '').trim());
  return SET_LOGO_ALIASES[key] || key;
}
