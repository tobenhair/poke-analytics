// Fire-and-forget beacons: runtime errors into client_errors, and anonymous
// per-session page views into page_views. Both are no-ops in static mode.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { state } from '../core/state.js';

// ── Error monitoring, stage 2: the client_errors beacon ──
// Reports runtime errors (captured by the early handlers near the top of the
// file, plus explicit calls at swallowed-error sites) into the insert-only
// client_errors table, so a failure in a scoring or load path is visible to
// the admin instead of dying in a toast. Fire-and-forget and hard-capped:
// reporting must never throw, loop, or flood.
const ERR_REPORT_MAX = 10;   // per session

let errReportedCount = 0;

const errReportedSeen = new Set();

export function reportClientError(entry) {
  try {
    if (!state.sbClient) return; // static mode or pre-init: nowhere to send
    const message = String(entry.message || 'unknown error').slice(0, 500);
    if (errReportedSeen.has(message) || errReportedCount >= ERR_REPORT_MAX) return;
    errReportedSeen.add(message);
    errReportedCount++;
    state.sbClient.from('client_errors').insert({
      user_id: state.sbUser ? state.sbUser.id : null,
      message,
      stack: entry.stack ? String(entry.stack).slice(0, 2000) : null,
      url: location.href.slice(0, 300),
      user_agent: navigator.userAgent.slice(0, 300),
      context: document.querySelector('.tab-btn.active')?.dataset.tab || null,
    }).then(() => {}, () => {});
  } catch (_) { /* reporting must never break the app */ }
}

export function initErrorReporting() {
  window.__onClientError = reportClientError;
  (window.__clientErrors || []).splice(0).forEach(reportClientError);
}

// ── Privacy-friendly analytics: anonymous, aggregate view counts ──
// Records which surface (tab, or the logged-out demo) was seen, at most ONCE per
// surface per session, into the insert-only page_views table. Deliberately
// self-rolled (no third-party script, no cookie) and privacy-minimal: no user
// id, IP, referrer or user agent is stored — just an anonymous count per
// surface, so it needs no consent banner. Fire-and-forget, hard-deduped, and a
// no-op in static mode (and pre-init) exactly like the error beacon.
const viewsRecorded = new Set();

export function recordView(view) {
  try {
    if (!state.sbClient) return;                 // static mode / pre-init: nowhere to send
    const v = String(view || '').slice(0, 40);
    if (!v || viewsRecorded.has(v)) return; // once per surface per session
    viewsRecorded.add(v);
    state.sbClient.from('page_views').insert({ view: v }).then(() => {}, () => {});
  } catch (_) { /* analytics must never break the app */ }
}
