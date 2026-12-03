const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { costOf, pickTier, buildRequest, worstCaseCost, main } = require('../cache-bill.js');

const prices = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'prices.json'), 'utf8'));
const haiku = prices['claude-haiku-5-5'];
const sonnet = prices['claude-sonnet-5-5'];
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-12, `${a} != ${b}`);

// Hand-calculated: 100×0.10 + 5000×0.125 + 50×0.50 = 660 → $0.00066
test('cache write is billed at the write price', () => {
  close(costOf({ input_tokens: 100, cache_creation_input_tokens: 5000, cache_read_input_tokens: 0, output_tokens: 50 }, haiku), 0.00066);
});

// 100×0.10 + 5000×0.01 + 50×0.50 = 85 → $0.000085
test('cache read is billed at the read price', () => {
  close(costOf({ input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 5000, output_tokens: 50 }, haiku), 0.000085);
});

// 600×0.125 + 400×0.20 = 155 → $0.000155
test('1-hour cache writes are split out and billed higher', () => {
  close(costOf({ input_tokens: 0, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 0,
    cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 400 } }, haiku), 0.000155);
});

// Cached tokens count toward Haiku's 100k prompt tier: 60k read + 50k input = 110k → upper tier.
// 50000×0.50 + 60000×0.05 = 28000 → $0.028
test('cached tokens count toward the prompt-length tier', () => {
  assert.strictEqual(pickTier(haiku, 100000).input, 0.10);
  assert.strictEqual(pickTier(haiku, 100001).input, 0.50);
  close(costOf({ input_tokens: 50000, cache_read_input_tokens: 60000, output_tokens: 0 }, haiku), 0.028);
});

// 1000×0.10 = 100 → $0.0001 (Sonnet 5.5 reads are 0.05× base)
test('sonnet cache read price', () => {
  close(costOf({ input_tokens: 0, cache_read_input_tokens: 1000, output_tokens: 0 }, sonnet), 0.0001);
});

test('only run B marks the context for caching', () => {
  const a = buildRequest({ model: 'm', maxTokens: 10, context: 'ctx', question: 'q', cache: false });
  const b = buildRequest({ model: 'm', maxTokens: 10, context: 'ctx', question: 'q', cache: true });
  assert.strictEqual(a.system[1].cache_control, undefined);
  assert.deepStrictEqual(b.system[1].cache_control, { type: 'ephemeral' });
});

test('worst-case estimate is above the real cost of the same request', () => {
  const req = buildRequest({ model: 'm', maxTokens: 120, context: 'x'.repeat(8000), question: 'q', cache: true });
  // Real worst case: 8000 chars ≈ 2000 tokens written + 120 output = 2000×0.125 + 120×0.5 = 310 → $0.00031
  assert.ok(worstCaseCost(req, haiku) > 0.00031);
});

const quiet = () => {};
const sample = ['--context=' + path.join(__dirname, '..', 'samples', 'context'),
  '--questions=' + path.join(__dirname, '..', 'samples', 'questions.txt'), '--fake', '--out='];

test('fake run: B reads the cache after the first request and costs less', async () => {
  const r = await main(sample, { log: quiet });
  assert.strictEqual(r.A.summary.requests, 10);
  assert.strictEqual(r.B.summary.requests, 10);
  assert.strictEqual(r.A.summary.cacheRead, 0);
  assert.ok(r.B.rows[0].usage.cache_creation_input_tokens > 0);
  assert.ok(r.B.rows.slice(1).every(x => x.usage.cache_read_input_tokens > 0));
  assert.ok(r.B.summary.cost < r.A.summary.cost);
});

test('a context under 512 tokens never caches, and every miss is reported', async () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'cb-'));
  fs.writeFileSync(path.join(dir, 'short.md'), 'tiny context');
  const lines = [];
  const r = await main([...sample, '--context=' + dir], { log: l => lines.push(l) });
  assert.strictEqual(r.B.summary.cacheRead, 0);
  assert.strictEqual(lines.filter(l => l.includes('cache miss')).length, 9);
});

test('the spend cap stops the run before it is passed', async () => {
  const lines = [];
  const r = await main([...sample, '--max-usd=0.0001'], { log: l => lines.push(l) });
  assert.ok(lines.some(l => l.startsWith('! stopped')));
  assert.ok(r.A.summary.requests < 10);
});

// Hand-calculated, Sonnet 5.5, 50,000-token context, 200-token question, 300 output, 100 requests:
//  plain = 50,200×2 + 300×10 = 103,400 µ$ → $0.1034 ; ×100 = $10.34
//  write = 50,000×2.50 + 200×2 + 300×10 = 128,400 → $0.1284
//  read  = 50,000×0.10 + 200×2 + 300×10 = 8,400 → $0.0084
//  B = 0.1284 + 99×0.0084 = $0.96 ; cold = 100×0.1284 = $12.84
test('estimate: sonnet, 100 questions about a 50k-token context', () => {
  const { estimate } = require('../cache-bill.js');
  const e = estimate({ contextTokens: 50000, questionTokens: 200, outputTokens: 300, n: 100, modelPrices: sonnet });
  close(e.perRequest.plain, 0.1034); close(e.perRequest.write, 0.1284); close(e.perRequest.read, 0.0084);
  close(e.A, 10.34); close(e.B, 0.96); close(e.cold, 12.84);
});

test('estimate: a context under 512 tokens gets no caching at all', () => {
  const { estimate } = require('../cache-bill.js');
  const e = estimate({ contextTokens: 400, questionTokens: 50, outputTokens: 100, n: 10, modelPrices: haiku });
  assert.ok(e.tooShort);
  close(e.B, e.A); close(e.cold, e.A);
});
