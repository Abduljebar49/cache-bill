#!/usr/bin/env node
// spend-check: total this month's AI API spend per provider from CSV exports.
const fs = require('fs');
const path = require('path');

const DATE_HINTS = ['date', 'datum', 'day', 'created'];
const COST_HINTS = ['cost', 'kosten', 'amount', 'total', 'price', 'betrag'];

function detectDelimiter(headerLine) {
  return (headerLine.match(/;/g) || []).length > (headerLine.match(/,/g) || []).length ? ';' : ',';
}

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const delim = detectDelimiter(lines[0]);
  const header = lines[0].split(delim).map(h => h.trim().toLowerCase());
  const rows = lines.slice(1).map(line => {
    const cells = line.split(delim);
    const row = {};
    header.forEach((h, i) => { row[h] = (cells[i] || '').trim(); });
    return row;
  });
  return { delim, header, rows };
}

function findCol(header, hints) {
  return header.find(h => hints.some(k => h.includes(k)));
}

// "$1,204.50" -> 1204.5 ; "1,23" (decimal comma) -> 1.23 ; "1.204,50" -> 1204.5
function parseCost(s) {
  let t = String(s).replace(/[^0-9.,-]/g, '');
  const lastComma = t.lastIndexOf(','), lastDot = t.lastIndexOf('.');
  if (lastComma > lastDot) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/,/g, '');
  return parseFloat(t);
}

// Returns "YYYY-MM" or null. Handles 2026-11-03, 11/03/2026 (US), 03.11.2026 (EU).
function monthOf(s) {
  let m;
  if ((m = s.match(/^(\d{4})-(\d{2})-\d{2}/))) return `${m[1]}-${m[2]}`;
  if ((m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/))) return `${m[3]}-${m[1].padStart(2, '0')}`;
  if ((m = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})/))) return `${m[3]}-${m[2].padStart(2, '0')}`;
  return null;
}

function spendByProvider(dir, month) {
  const result = {}, problems = [];
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.csv'))) {
    const provider = path.basename(file, '.csv');
    const { header, rows } = parseCsv(fs.readFileSync(path.join(dir, file), 'utf8'));
    const dateCol = findCol(header, DATE_HINTS), costCol = findCol(header, COST_HINTS);
    if (!dateCol || !costCol) { problems.push(`${file}: no date or cost column (${header.join(', ')})`); continue; }
    let total = 0, skipped = 0;
    for (const row of rows) {
      const ym = monthOf(row[dateCol]), cost = parseCost(row[costCol]);
      if (!ym || isNaN(cost)) { skipped++; continue; }
      if (ym === month) total += cost;
    }
    if (skipped) problems.push(`${file}: skipped ${skipped} unreadable row(s)`);
    result[provider] = total;
  }
  return { result, problems };
}

function main() {
  const args = process.argv.slice(2);
  const dir = args.find(a => !a.startsWith('--')) || '.';
  const get = name => { const a = args.find(x => x.startsWith(`--${name}=`)); return a && a.split('=')[1]; };
  const now = new Date();
  const month = get('month') || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const budget = get('budget') ? parseFloat(get('budget')) : null;
  const { result: spend, problems } = spendByProvider(dir, month);
  const total = Object.values(spend).reduce((a, b) => a + b, 0);
  console.log(`AI spend for ${month}`);
  for (const [p, v] of Object.entries(spend)) console.log(`  ${p.padEnd(12)} $${v.toFixed(2)}`);
  console.log(`  ${'TOTAL'.padEnd(12)} $${total.toFixed(2)}`);
  for (const p of problems) console.log(`! ${p}`);
  if (budget !== null && total > budget) { console.log(`⚠ Over budget: $${total.toFixed(2)} > $${budget.toFixed(2)}`); process.exitCode = 1; }
  else if (budget !== null) console.log(`✓ Under budget ($${budget.toFixed(2)})`);
}

if (require.main === module) main();
module.exports = { parseCsv, parseCost, monthOf, spendByProvider };
