// Unit tests for the backup retention rule (scripts/prune-backups.mjs). Deleting
// backups is irreversible, so the age cut-off and both safety rails are pinned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expiredBackupDirs, parseListing, parseDateDir } from '../../scripts/prune-backups.mjs';

const weekly = ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26',
                '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-23',
                '2026-11-30', '2026-12-07'];

test('deletes folders older than 30 days, oldest first', () => {
  // today 2026-12-13 → cutoff 2026-11-13; everything before it goes.
  assert.deepEqual(expiredBackupDirs(weekly, '2026-12-13'),
    ['2026-10-05', '2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02', '2026-11-09']);
});

test('a folder exactly 30 days old is kept (strictly older only)', () => {
  assert.deepEqual(expiredBackupDirs(['2026-11-13', '2026-11-12', ...weekly.slice(-4)], '2026-12-13'),
    ['2026-11-12']);
});

test('the newest minKeep folders survive even when all are old', () => {
  // The job stopped for months: a 30-day rule alone would delete everything.
  const stale = ['2026-01-05', '2026-01-12', '2026-01-19', '2026-01-26', '2026-02-02'];
  assert.deepEqual(expiredBackupDirs(stale, '2026-12-13'), ['2026-01-05']);
  assert.deepEqual(expiredBackupDirs(stale, '2026-12-13', { minKeep: 5 }), []);
});

test('non-date or impossible folder names are never deleted', () => {
  const dirs = ['notes', '2026-02-31', '2026-1-05', 'restore', '2025-01-01', ...weekly.slice(-4)];
  assert.deepEqual(expiredBackupDirs(dirs, '2026-12-13'), ['2025-01-01']);
  assert.equal(parseDateDir('2026-02-31'), null);
  assert.equal(parseDateDir('2026-02-28'), Date.UTC(2026, 1, 28));
});

test('duplicates are counted once and days is configurable', () => {
  assert.deepEqual(expiredBackupDirs([...weekly, ...weekly], '2026-12-13', { days: 60, minKeep: 1 }),
    ['2026-10-05', '2026-10-12']);
});

test('rejects bad arguments instead of guessing', () => {
  assert.throws(() => expiredBackupDirs(weekly, '13/12/2026'));
  assert.throws(() => expiredBackupDirs(weekly, '2026-12-13', { days: 0 }));
  assert.throws(() => expiredBackupDirs(weekly, '2026-12-13', { minKeep: 0 }));
});

test('parses the folder lines of an `aws s3 ls` listing', () => {
  const listing = [
    '                           PRE 2026-11-30/',
    '                           PRE 2026-12-07/',
    '2026-12-07 06:01:02       1234 stray-file.txt',
    '',
  ].join('\n');
  assert.deepEqual(parseListing(listing), ['2026-11-30', '2026-12-07']);
});
