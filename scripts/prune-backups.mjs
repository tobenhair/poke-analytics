// ============================================================
// Backup retention — which off-site backups are old enough to delete
// ============================================================
// The weekly backup job (.github/workflows/backup.yml) writes one folder per run
// to the private bucket: backups/<YYYY-MM-DD>/. Left alone that grows forever,
// so after each successful upload the job pipes the bucket listing through this
// script and deletes the folders it prints.
//
// The decision is a pure function (expiredBackupDirs) so it is unit-tested
// (tests/unit/prune-backups.test.mjs) — deleting backups is the one place a
// date bug costs real data. Two safety rules beyond the age cut-off:
//   • the newest `minKeep` folders are always kept, whatever their age — if the
//     job stops running for a month, the next run must not wipe every backup;
//   • anything that isn't a well-formed YYYY-MM-DD folder name is ignored, never
//     deleted (a hand-made folder in the bucket is not ours to remove).
//
// CLI: reads `aws s3 ls s3://<bucket>/backups/` output on stdin and prints one
// folder name per line to delete.
//   aws s3 ls … | node scripts/prune-backups.mjs [--days 30] [--min-keep 4] [--today YYYY-MM-DD]
// ============================================================

import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DATE_DIR = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86400000;

/** Parse a YYYY-MM-DD folder name to a UTC midnight timestamp, or null. */
export function parseDateDir(name) {
  const m = DATE_DIR.exec(name);
  if (!m) return null;
  const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  // Reject impossible dates (2026-02-31 rolls over to March in Date.UTC).
  return fmtDate(t) === name ? t : null;
}

function fmtDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Folder names from an `aws s3 ls <prefix>/` listing: its "PRE <name>/" lines.
 * @param {string} listing
 * @returns {string[]}
 */
export function parseListing(listing) {
  return String(listing)
    .split('\n')
    .map(l => /^\s*PRE\s+(.+?)\/\s*$/.exec(l))
    .filter(Boolean)
    .map(m => m[1]);
}

/**
 * The backup folders to delete: dated more than `days` days before `today`,
 * excluding the newest `minKeep` dated folders.
 * @param {string[]} dirs       folder names, e.g. ['2026-11-02', '2026-11-09']
 * @param {string}   today      YYYY-MM-DD (UTC)
 * @param {{days?: number, minKeep?: number}} [opts]
 * @returns {string[]} oldest first
 */
export function expiredBackupDirs(dirs, today, { days = 30, minKeep = 4 } = {}) {
  const now = parseDateDir(today);
  if (now == null) throw new Error(`today must be YYYY-MM-DD, got ${JSON.stringify(today)}`);
  if (!(days > 0)) throw new Error(`days must be > 0, got ${days}`);
  if (!(minKeep >= 1)) throw new Error(`minKeep must be ≥ 1, got ${minKeep}`);
  const dated = [...new Set(dirs)]
    .map(name => ({ name, t: parseDateDir(name) }))
    .filter(d => d.t != null)
    .sort((a, b) => b.t - a.t);            // newest first
  const cutoff = now - days * DAY_MS;
  return dated
    .slice(minKeep)                        // the newest minKeep are never touched
    .filter(d => d.t < cutoff)             // strictly older than the window
    .map(d => d.name)
    .reverse();
}

function argValue(argv, flag, fallback) {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] != null ? argv[i + 1] : fallback;
}

async function main(argv) {
  const days = Number(argValue(argv, '--days', 30));
  const minKeep = Number(argValue(argv, '--min-keep', 4));
  const today = argValue(argv, '--today', fmtDate(Date.now()));
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  for (const dir of expiredBackupDirs(parseListing(input), today, { days, minKeep })) {
    process.stdout.write(dir + '\n');
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(err => { console.error(err.message); process.exit(1); });
}
