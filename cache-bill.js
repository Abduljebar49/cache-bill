#!/usr/bin/env node
// cache-bill: what does Claude API prompt caching actually save?
// Sends the same questions about one long context twice (A: no caching, B: caching)
// and prints the real bill for each run, priced from the API's own usage numbers.
const fs = require('fs');
const path = require('path');

const API_URL = 'https://api.anthropic.com/v1/messages';
const API_VERSION = process.env.ANTHROPIC_VERSION || '2026-10-21';
const INSTRUCTIONS = 'Answer questions about the project files below. Be brief: at most two sentences.';

function parseArgs(argv) {
  const opts = {
    context: 'samples/context', questions: 'samples/questions.txt', model: 'claude-haiku-5-5',
    n: 10, maxTokens: 120, maxUsd: 1, prices: path.join(__dirname, 'prices.json'), fake: false, out: 'results',
    estimate: false, contextTokens: 50000, questionTokens: 200, outputTokens: 300,
  };
  const nums = { 'context-tokens': 'contextTokens', 'question-tokens': 'questionTokens', 'output-tokens': 'outputTokens' };
  for (const a of argv) {
    const [k, v] = a.replace(/^--/, '').split('=');
    if (k === 'fake') opts.fake = true;
    else if (k === 'estimate') opts.estimate = true;
    else if (k in nums) opts[nums[k]] = Number(v);
    else if (k === 'max-usd') opts.maxUsd = Number(v);
    else if (k === 'max-tokens') opts.maxTokens = Number(v);
    else if (k === 'n') opts.n = Number(v);
    else if (k in opts) opts[k] = v;
    else throw new Error(`unknown option --${k}`);
  }
  return opts;
}

// A file, or every file in a folder (sorted, so the context is identical on every run).
function loadContext(p) {
  const stat = fs.statSync(p);
  if (stat.isFile()) return fs.readFileSync(p, 'utf8');
  return fs.readdirSync(p).sort()
    .filter(f => fs.statSync(path.join(p, f)).isFile())
    .map(f => `=== ${f} ===\n${fs.readFileSync(path.join(p, f), 'utf8')}`)
    .join('\n\n');
}

function loadQuestions(p, n) {
  return fs.readFileSync(p, 'utf8').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, n);
}

function buildRequest({ model, maxTokens, context, question, cache }) {
  const contextBlock = { type: 'text', text: context };
  if (cache) contextBlock.cache_control = { type: 'ephemeral' };
  return {
    model,
    max_tokens: maxTokens,
    system: [{ type: 'text', text: INSTRUCTIONS }, contextBlock],
    messages: [{ role: 'user', content: question }],
  };
}

function pickTier(modelPrices, promptTokens) {
  return modelPrices.tiers.find(t => t.upToPromptTokens === null || promptTokens <= t.upToPromptTokens);
}

// Dollars for one response. input_tokens EXCLUDES cached tokens (Anthropic docs),
// so the prompt length is input + cache writes + cache reads.
function costOf(usage, modelPrices) {
  const input = usage.input_tokens || 0;
  const read = usage.cache_read_input_tokens || 0;
  const created = usage.cache_creation_input_tokens || 0;
  const w1h = (usage.cache_creation && usage.cache_creation.ephemeral_1h_input_tokens) || 0;
  const w5m = created - w1h;
  const tier = pickTier(modelPrices, input + read + created);
  return (input * tier.input + w5m * tier.write5m + w1h * tier.write1h +
    read * tier.read + (usage.output_tokens || 0) * tier.output) / 1e6;
}

// Worst case before we send: every prompt token billed as a cache write, every output token used.
// 2.5 characters per token over-counts on purpose (English is usually ~4).
function worstCaseCost(request, modelPrices) {
  const chars = JSON.stringify(request.system).length + JSON.stringify(request.messages).length;
  const tokens = Math.ceil(chars / 2.5);
  const tier = pickTier(modelPrices, tokens);
  return (tokens * Math.max(tier.input, tier.write5m, tier.write1h) + request.max_tokens * tier.output) / 1e6;
}

async function callApi(request) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set (or use --fake for a dry run)');
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': API_VERSION, 'content-type': 'application/json' },
    body: JSON.stringify(request),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`API ${res.status}: ${body}`);
  return JSON.parse(body);
}

// Offline stand-in for the API, for tests and --fake dry runs. NOT real numbers.
// Mimics the documented rules: 4 chars ≈ 1 token, prefixes under 512 tokens aren't cached.
function makeFakeApi() {
  const cache = new Set();
  return async request => {
    const prefix = request.system.map(b => b.text).join('');
    const prefixTokens = Math.ceil(prefix.length / 4);
    const rest = Math.ceil(JSON.stringify(request.messages).length / 4);
    const marked = request.system.some(b => b.cache_control);
    const usage = { input_tokens: rest, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 40 };
    if (marked && prefixTokens >= 512) {
      if (cache.has(prefix)) usage.cache_read_input_tokens = prefixTokens;
      else { cache.add(prefix); usage.cache_creation_input_tokens = prefixTokens; }
    } else usage.input_tokens += prefixTokens;
    return { usage, content: [{ type: 'text', text: '(fake answer)' }] };
  };
}

// Price-sheet math, no API calls: the same N requests priced three ways.
//  A    no caching: every request pays full input price for the whole prompt
//  B    caching, requests within the cache lifetime: 1 write, then N-1 reads
//  cold caching, but every request arrives after the cache expired: N writes
function estimate({ contextTokens, questionTokens, outputTokens, n, modelPrices }) {
  const one = usage => costOf({ output_tokens: outputTokens, ...usage }, modelPrices);
  const tooShort = contextTokens < 512; // documented minimum: shorter prompts are processed without caching, no error
  const plain = one({ input_tokens: contextTokens + questionTokens });
  const write = tooShort ? plain : one({ input_tokens: questionTokens, cache_creation_input_tokens: contextTokens });
  const read = tooShort ? plain : one({ input_tokens: questionTokens, cache_read_input_tokens: contextTokens });
  return {
    perRequest: { plain, write, read },
    A: plain * n,
    B: write + read * (n - 1),
    cold: write * n,
    tooShort,
  };
}

function summarize(rows) {
  const sum = k => rows.reduce((s, r) => s + (r.usage[k] || 0), 0);
  return {
    requests: rows.length,
    input: sum('input_tokens'), cacheWrite: sum('cache_creation_input_tokens'),
    cacheRead: sum('cache_read_input_tokens'), output: sum('output_tokens'),
    cost: rows.reduce((s, r) => s + r.cost, 0),
  };
}

async function runOnce({ label, cache, opts, context, questions, api, modelPrices, spent, log }) {
  const rows = [];
  for (let i = 0; i < questions.length; i++) {
    const request = buildRequest({ model: opts.model, maxTokens: opts.maxTokens, context, question: questions[i], cache });
    const worst = worstCaseCost(request, modelPrices);
    if (spent.total + worst > opts.maxUsd) {
      log(`! stopped before ${label} request ${i + 1}: worst case $${worst.toFixed(4)} would pass the $${opts.maxUsd} cap`);
      break;
    }
    const res = await api(request);
    const cost = costOf(res.usage, modelPrices);
    spent.total += cost;
    rows.push({ question: questions[i], usage: res.usage, cost });
    const u = res.usage;
    if (cache && i > 0 && !u.cache_read_input_tokens) {
      log(`! ${label} request ${i + 1}: cache miss (write ${u.cache_creation_input_tokens || 0}, read 0)`);
    }
  }
  return rows;
}

function fmtRow(label, s) {
  return [label.padEnd(14), String(s.requests).padStart(4), String(s.input).padStart(9),
    String(s.cacheWrite).padStart(9), String(s.cacheRead).padStart(9), String(s.output).padStart(7),
    ('$' + s.cost.toFixed(6)).padStart(11)].join(' ');
}

function runEstimate(opts, prices, modelPrices, log) {
  const e = estimate({ contextTokens: opts.contextTokens, questionTokens: opts.questionTokens,
    outputTokens: opts.outputTokens, n: opts.n, modelPrices });
  const $ = v => '$' + v.toFixed(2);
  const pct = v => (v >= 0 ? '-' : '+') + Math.abs(v).toFixed(1) + '%';
  log(`PRICE-SHEET MATH (no API calls) · prices checked ${prices._checked}`);
  log(`${opts.model} · ${opts.n} requests · ${opts.contextTokens} context + ${opts.questionTokens} question tokens in · ${opts.outputTokens} out\n`);
  if (e.tooShort) log('! context under 512 tokens: it will not be cached, and the API returns no error\n');
  log(`A  no caching               ${$(e.A).padStart(8)}`);
  log(`B  caching, within 5 min    ${$(e.B).padStart(8)}   ${pct(100 * (1 - e.B / e.A))}`);
  log(`C  caching, cache expired   ${$(e.cold).padStart(8)}   ${pct(100 * (1 - e.cold / e.A))}`);
  log(`\nper request: no cache $${e.perRequest.plain.toFixed(4)} · first (write) $${e.perRequest.write.toFixed(4)} · later (read) $${e.perRequest.read.toFixed(4)}`);
  return e;
}

async function main(argv, { api, log = console.log } = {}) {
  const opts = parseArgs(argv);
  const prices = JSON.parse(fs.readFileSync(opts.prices, 'utf8'));
  const modelPrices = prices[opts.model];
  if (!modelPrices) throw new Error(`no prices for ${opts.model} in ${opts.prices}`);
  if (opts.estimate) return runEstimate(opts, prices, modelPrices, log);
  const context = loadContext(opts.context);
  const questions = loadQuestions(opts.questions, opts.n);
  api = api || (opts.fake ? makeFakeApi() : callApi);
  if (opts.fake) log('FAKE RUN: offline stand-in, these are not real API numbers\n');
  log(`model ${opts.model} · ${questions.length} questions · context ${context.length} chars · cap $${opts.maxUsd} · prices checked ${prices._checked}\n`);

  const spent = { total: 0 };
  const a = await runOnce({ label: 'A no cache', cache: false, opts, context, questions, api, modelPrices, spent, log });
  const b = await runOnce({ label: 'B cache', cache: true, opts, context, questions, api, modelPrices, spent, log });
  const sa = summarize(a), sb = summarize(b);

  log('\nrun            reqs     input  cache-wr  cache-rd  output        cost');
  log(fmtRow('A no cache', sa));
  log(fmtRow('B cache', sb));
  if (sa.requests && sa.requests === sb.requests && sa.cost > 0) {
    log(`\nsaving: ${(100 * (1 - sb.cost / sa.cost)).toFixed(1)}% · whole experiment: $${spent.total.toFixed(6)}`);
  } else {
    log(`\nruns not comparable (A ${sa.requests} vs B ${sb.requests} requests) · whole experiment: $${spent.total.toFixed(6)}`);
  }

  const result = { when: new Date().toISOString(), fake: opts.fake, model: opts.model, apiVersion: API_VERSION,
    pricesChecked: prices._checked, contextChars: context.length, A: { summary: sa, rows: a }, B: { summary: sb, rows: b } };
  if (opts.out) {
    fs.mkdirSync(opts.out, { recursive: true });
    const file = path.join(opts.out, `${result.when.replace(/[:.]/g, '-')}${opts.fake ? '-fake' : ''}.json`);
    fs.writeFileSync(file, JSON.stringify(result, null, 2));
    log(`raw usage saved: ${file}`);
  }
  return result;
}

module.exports = { parseArgs, buildRequest, pickTier, costOf, worstCaseCost, makeFakeApi, summarize, estimate, main };

if (require.main === module) {
  main(process.argv.slice(2)).catch(e => { console.error(`error: ${e.message}`); process.exit(2); });
}
