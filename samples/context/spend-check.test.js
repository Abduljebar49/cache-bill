const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { parseCost, monthOf, spendByProvider } = require('../spend-check');

test('parses US, EU and plain cost formats', () => {
  assert.strictEqual(parseCost('$3.96'), 3.96);
  assert.strictEqual(parseCost('$1,204.50'), 1204.5);
  assert.strictEqual(parseCost('1,23'), 1.23);        // decimal comma (EU export)
  assert.strictEqual(parseCost('1.204,50'), 1204.5);
});

test('reads ISO, US and EU dates', () => {
  assert.strictEqual(monthOf('2026-11-03'), '2026-11');
  assert.strictEqual(monthOf('11/03/2026'), '2026-11');
  assert.strictEqual(monthOf('03.11.2026'), '2026-11'); // the row v1 silently skipped
});

test('November sample totals match the hand-checked numbers', () => {
  const { result, problems } = spendByProvider(path.join(__dirname, '..', 'samples'), '2026-11');
  assert.deepStrictEqual(problems, []);
  assert.strictEqual(result.deepseek.toFixed(2), '1.77');
  assert.strictEqual(result.fal.toFixed(2), '13.20');
  assert.strictEqual(result.elevenlabs.toFixed(2), '3.95'); // was $0.00 in v1
});
