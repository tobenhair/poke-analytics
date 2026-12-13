-- ============================================================
-- One-off: purge the manual snapshots that predate the daily ingestion
-- ============================================================
-- Before 2026-08-01 the snapshot history was entered by hand (a monthly cadence,
-- partly a backfill). From August the cardmarket-daily Edge Function writes one
-- row per product per day. The old manual rows are on a different basis and
-- cadence from the daily series, so this removes them and leaves the
-- automated history only.
--
-- What changes in the app afterwards: every chart starts at 2026-08-01; the
-- "since first snapshot" set-value trend, the drawdown "vs tracked peak" and
-- the data-maturity span are re-based to the daily history. Fair prices are
-- unaffected (they use only the latest snapshot).
--
-- SAFETY
--   1. Take a backup first: Actions → "Database backup" → Run workflow, and
--      confirm the new backups/<date>/ folder is in the bucket. (Or Data Entry →
--      ⬇ Download backup.) This delete cannot be undone otherwise.
--   2. Run STEP 1 (read-only) and read the output. In the Supabase SQL editor,
--      highlight a step and run just the selection.
--   3. Run STEP 2. It is one transaction and prints the rows it removed.
--
-- A product with NO snapshot on/after the cutoff keeps its old rows: deleting
-- them would leave it with no price at all, and it would drop off the board.
-- STEP 1 lists those products. To delete them anyway, use the stricter variant
-- at the end of STEP 2.
--
-- Runs as the SQL editor's owner role (bypasses RLS). The pivot of these rows
-- into the client's arrays needs no change: the loaders read whatever dates
-- remain.
-- ============================================================

-- ── STEP 1 — preview (read-only) ────────────────────────────────────────────

-- How much goes, and the date range it covers.
select count(*)                       as rows_to_delete,
       count(distinct s.product_id)   as products_affected,
       min(s.snapshot_date)           as oldest,
       max(s.snapshot_date)           as newest
from public.snapshots s
where s.snapshot_date < date '2026-08-01'
  and exists (select 1 from public.snapshots d
              where d.product_id = s.product_id and d.snapshot_date >= date '2026-08-01');

-- Products that would be left with no snapshots — kept as-is by STEP 2.
select p.name, p.type, p.release, count(s.id) as old_rows, max(s.snapshot_date) as last_snapshot
from public.products p
join public.snapshots s on s.product_id = p.id
group by p.id, p.name, p.type, p.release
having max(s.snapshot_date) < date '2026-08-01'
order by p.release desc, p.name;

-- ── STEP 2 — delete (one transaction) ───────────────────────────────────────

begin;

delete from public.snapshots s
where s.snapshot_date < date '2026-08-01'
  and exists (select 1 from public.snapshots d
              where d.product_id = s.product_id and d.snapshot_date >= date '2026-08-01')
returning s.product_id, s.snapshot_date, s.price, s.set_value;

-- Sanity check before committing: nothing pre-cutoff should remain except
-- the products STEP 1 listed as having no daily data.
select count(*) as pre_cutoff_rows_left from public.snapshots where snapshot_date < date '2026-08-01';

commit;   -- or: rollback;

-- Stricter variant — also removes the old rows of products with no daily data
-- (they will have no price and drop off the board until data is entered for
-- them). Only if that is what you want:
--
-- delete from public.snapshots where snapshot_date < date '2026-08-01';
