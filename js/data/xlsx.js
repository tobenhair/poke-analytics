// The workbook reader: parseXlsx() turns pokemon_data.xlsx into the aligned
// products / historicalData / histDates the app runs on. Keep
// scripts/validate-workbook.mjs in step with it.
// Part of the index.html split (IMPLEMENTATION.md item 17). Declarations only:
// nothing here runs when the module loads.

import { formatISO } from '../app.js';
import { PRODUCT_TYPE_CODES, deriveProducts } from '../../metrics.js';

// ── helpers ──────────────────────────────────────────────────
function col(row, ...candidates) {
  for (const c of candidates) {
    if (row[c] !== undefined && row[c] !== null && row[c] !== '') return row[c];
  }
  return null;
}
function isValidDate(str) {
  const d = new Date(str);
  return !isNaN(d.getTime());
}

// ── main validator + parser ───────────────────────────────────
export function parseXlsx(arrayBuffer) {
  const wb = XLSX.read(arrayBuffer, { type: 'array', cellDates: true });
  const errors = [];

  // ════════════════════════════════════════
  // Sheet 1: Summary
  // ════════════════════════════════════════
  if (!wb.Sheets['Summary']) {
    errors.push('Missing sheet named "Summary" — check sheet tab name is exactly "Summary"');
  }
  if (!wb.Sheets['Historical Data']) {
    errors.push('Missing sheet named "Historical Data" — check sheet tab name is exactly "Historical Data"');
  }
  if (errors.length) throw new Error(errors.join('||'));

  const rows = XLSX.utils.sheet_to_json(wb.Sheets['Summary'], { defval: null });
  if (!rows.length) errors.push('Summary sheet has no data rows');
  if (errors.length) throw new Error(errors.join('||'));

  const seenNames = new Set();
  const newProducts = [];

  rows.forEach((row, i) => {
    const rowNum = i + 2;
    const name     = col(row, 'Product');
    const type     = col(row, 'Type');
    const rawRelease = col(row, 'Release Date');
    const rawPacks   = col(row, 'Packs');
    const pfx = `Summary row ${rowNum}`;

    // Name
    if (!name || String(name).trim() === '')
      errors.push(`${pfx}: missing Product name`);
    else if (seenNames.has(name))
      errors.push(`${pfx}: duplicate Product name "${name}" — each product must appear only once`);
    else seenNames.add(name);

    const label = name ? `"${name}"` : `row ${rowNum}`;

    // Type
    if (!type)
      errors.push(`Summary ${label}: missing Type — must be one of ${PRODUCT_TYPE_CODES.join(', ')}`);
    else if (!PRODUCT_TYPE_CODES.includes(String(type).toUpperCase()))
      errors.push(`Summary ${label}: invalid Type "${type}" — must be exactly one of ${PRODUCT_TYPE_CODES.join(', ')}`);

    // Release date
    if (!rawRelease)
      errors.push(`Summary ${label}: missing Release Date`);
    else {
      const releaseStr = rawRelease instanceof Date
        ? rawRelease.toISOString().slice(0,10)
        : String(rawRelease);
      if (!isValidDate(releaseStr))
        errors.push(`Summary ${label}: Release Date "${rawRelease}" is not a valid date`);
    }

    // Packs (optional) — a per-product override of the type's default booster
    // count; required for a variable-pack COLLECTION. A positive whole number.
    let packs = null;
    if (rawPacks != null && String(rawPacks).trim() !== '') {
      packs = Number(rawPacks);
      if (!Number.isInteger(packs) || packs < 1)
        errors.push(`Summary ${label}: Packs "${rawPacks}" must be a whole number ≥ 1`);
    } else if (String(type).toUpperCase() === 'COLLECTION') {
      errors.push(`Summary ${label}: a COLLECTION needs a Packs value (its pack count varies)`);
    }

    if (errors.length === 0) {
      const releaseStr = rawRelease instanceof Date
        ? rawRelease.toISOString().slice(0,10)
        : String(rawRelease);
      newProducts.push({
        name: String(name).trim(),
        type: String(type).toUpperCase(),
        release: releaseStr,
        // Optional per-product pack override (variable-pack COLLECTION); null =
        // use the type default in deriveProducts.
        packs,
        // Promo value is a per-snapshot column in Historical Data now (it moves
        // over time), read below — not a static Summary field.
        // boosters read from Historical Data below
        boosters: null,
        age: null, price: null, setVal: null,
        pricePerBooster: null, svPerBooster: null,
        ageWeight: null, score: null
      });
    }
  });

  // ════════════════════════════════════════
  // Sheet 2: Historical Data
  // ════════════════════════════════════════
  const histRows = XLSX.utils.sheet_to_json(wb.Sheets['Historical Data'], { defval: null });
  if (!histRows.length) errors.push('Historical Data sheet has no data rows');

  // Stop early if Summary errors — no point cross-checking
  if (errors.length) throw new Error(errors.join('||'));

  const histMap  = {};
  const dateSet  = [];
  const histNames = new Set();

  histRows.forEach((row, i) => {
    const rowNum = i + 2;
    const name   = col(row, 'Product');
    const date   = col(row, 'Snapshot Date', 'Date');
    const price  = col(row, 'Price (€)', 'Price');
    const sv     = col(row, 'Set Value (€)', 'Set Value');
    // Promo Value (€) — optional per-snapshot column: the bundled promo card's
    // own value on that date (it moves over time), subtracted from price for the
    // pack economics. Blank = none.
    const promo  = col(row, 'Promo Value (€)', 'Promo Value');

    if (!name && !date) return; // skip fully blank rows

    if (!name) { errors.push(`Historical Data row ${rowNum}: missing Product name`); return; }
    if (!date) { errors.push(`Historical Data row ${rowNum}: missing Snapshot Date for "${name}"`); return; }

    // Price, Set Value and Promo Value: if present must be non-negative
    if (price !== null && (isNaN(parseFloat(price)) || parseFloat(price) < 0))
      errors.push(`Historical Data row ${rowNum} ("${name}"): Price must be a non-negative number (got "${price}")`);
    if (sv !== null && (isNaN(parseFloat(sv)) || parseFloat(sv) < 0))
      errors.push(`Historical Data row ${rowNum} ("${name}"): Set Value must be a non-negative number (got "${sv}")`);
    if (promo !== null && (isNaN(parseFloat(promo)) || parseFloat(promo) < 0))
      errors.push(`Historical Data row ${rowNum} ("${name}"): Promo Value must be a non-negative number (got "${promo}")`);

    histNames.add(String(name).trim());

    if (!histMap[name]) histMap[name] = {};
    const dateStr = formatISO(date);
    if (!histMap[name][dateStr]) histMap[name][dateStr] = { price: null, setVal: null, promo: null };
    if (price !== null) histMap[name][dateStr].price  = parseFloat(price);
    if (sv    !== null) histMap[name][dateStr].setVal = parseFloat(sv);
    if (promo !== null) histMap[name][dateStr].promo  = parseFloat(promo);
    if (!dateSet.includes(dateStr)) dateSet.push(dateStr);
  });

  // Cross-check: every Summary product should have at least one history row
  seenNames.forEach(name => {
    if (!histNames.has(name))
      errors.push(`"${name}" is in Summary but has no rows in Historical Data`);
  });

  // Cross-check: warn about history rows for unknown products
  histNames.forEach(name => {
    if (!seenNames.has(name))
      errors.push(`Historical Data contains "${name}" which does not exist in Summary`);
  });

  // Stop if any errors accumulated
  if (errors.length) throw new Error(errors.join('||'));

  // Chronological order, not sheet-row order: histDates must be ascending so
  // "latest = last index" holds, snapshotGaps() reads real gaps, and the
  // time-axis charts draw left-to-right. ISO YYYY-MM-DD sorts lexicographically.
  // (The Supabase loader already sorts; the hardcoded fallback is authored sorted.)
  dateSet.sort();

  // ── Build aligned historical arrays ──
  const newHistoricalData = {};
  Object.entries(histMap).forEach(([name, byDate]) => {
    newHistoricalData[name] = {
      price:  dateSet.map(d => byDate[d]?.price  ?? null),
      setVal: dateSet.map(d => byDate[d]?.setVal ?? null),
      promo:  dateSet.map(d => byDate[d]?.promo  ?? null),
    };
  });

  // ── Derive all calculated fields from static inputs + latest hist snapshot ──
  deriveProducts(newProducts, newHistoricalData).forEach(e => errors.push(e));

  if (errors.length) throw new Error(errors.join('||'));

  // ── Sheet 3: Links (optional) ──
  const newLinks = {};
  if (wb.Sheets['Links']) {
    const linkRows = XLSX.utils.sheet_to_json(wb.Sheets['Links'], { defval: null });
    linkRows.forEach(row => {
      const name = col(row, 'Product');
      const url  = col(row, 'URL', 'Cardmarket URL', 'Link');
      if (name && url && String(url).startsWith('http')) {
        newLinks[String(name).trim()] = String(url).trim();
      }
    });
  }

  return { newProducts, newHistoricalData, newHistDates: dateSet, newLinks };
}
