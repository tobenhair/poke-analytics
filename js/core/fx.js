// Display currency: the EUR→currency rates and their metadata. € stays the only
// stored unit; conversion happens at render time (see format.js money()).
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs at import time except building constants.

import { state } from './state.js';

// ── Global display currency (display-only; € stays the canonical unit) ──
// The user's chosen currency, the EUR→currency rates (fetched once from a free
// key-less FX API), and the currency-aware money formatters used everywhere a
// price is shown. € is the only *stored* unit — the shared catalogue, set values
// and every SV/Booster · Wtd-Score derivation stay in €; those ranking metrics
// are ratios of two € amounts, so a single positive FX rate cancels out of them
// and only the absolute-money figures (price, fair price, €/booster, set value,
// P&L, targets) are converted, at *render* time. Every field the user types into
// (Data Entry, cost basis, fixed alert target) also stays €. A single current
// rate is used across the whole page (board, charts, drill-down, portfolio); if
// the FX fetch fails we fall back to €-only, so the page is never blocked on the
// network.
export const CURRENCY_META = {
  EUR: { symbol: '€',  suffix: '' },
  USD: { symbol: '$',  suffix: '' },
  GBP: { symbol: '£',  suffix: '' },
  SEK: { symbol: '',   suffix: ' kr' },
};

// The live EUR→active-currency multiplier (1 when €, or the FX fetch failed).
export function fxRate() { return state.fxRates[state.displayCurrency] != null ? state.fxRates[state.displayCurrency] : 1; }

export function curMeta() { return CURRENCY_META[state.displayCurrency] || CURRENCY_META.EUR; }

// Where the rates come from (Frankfurter — ECB data, free, no API key), tried
// in order until one answers with a usable `rates` object.
//
// Two hosts on purpose. Frankfurter's current documented host is
// api.frankfurter.dev, whose v1 endpoint names its parameters `base`/`symbols`.
// api.frankfurter.app is the older host, and there the same call spells them
// `from`/`to` — on the *new* API `from`/`to` mean a date range instead, so the
// URLs are not interchangeable and each host needs its own. Keeping the legacy
// host as a fallback costs one extra request only when the first one fails.
// Both shapes reply `{ ..., rates: { USD: 1.09, … } }`, so parsing is shared.
const FX_ENDPOINTS = [
  (cs) => `https://api.frankfurter.dev/v1/latest?base=EUR&symbols=${cs}`,
  (cs) => `https://api.frankfurter.app/latest?from=EUR&to=${cs}`,
];

// Fetch EUR→{USD,GBP,SEK} once. Best-effort: on failure fxRates stays €-only
// and the picker offers just €. That degradation is fine; doing it *silently*
// was not — a €-only picker looked like a missing feature rather than a failed
// network call, with nothing in the console and nothing in the UI to say so.
export async function fetchFxRates(reportError = () => {}) {
  const wanted = Object.keys(CURRENCY_META).filter(c => c !== 'EUR');
  const failures = [];

  for (const buildUrl of FX_ENDPOINTS) {
    const url = buildUrl(wanted.join(','));
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.json();
      if (!data || !data.rates || !Object.keys(data.rates).length) throw new Error('no rates in response');
      state.fxRates = { EUR: 1, ...data.rates };
      state.fxError = null;
      return;
    } catch (err) {
      failures.push(`${new URL(url).host}: ${err.message || err}`);
    }
  }

  // Every endpoint failed — keep the app working in € and make it explain why.
  state.fxRates = { EUR: 1 };
  state.fxError = failures.join(' · ');
  console.warn('FX rates unavailable, showing € only —', state.fxError);
  reportError({ message: 'FX rates unavailable: ' + state.fxError });
}
