# cache-bill

What does prompt caching on the Claude API actually save? `cache-bill` asks the same questions about one long context twice, once without caching (run A) and once with it (run B), and prints the bill for each run. Every dollar is calculated from the token counts the API itself returns, at the prices in `prices.json`.

Built for the Build Bill Break video on prompt caching.

## Price-sheet math (no API key, no cost)
```bash
node cache-bill.js --estimate --model=claude-sonnet-5-5 --n=100 --context-tokens=50000 --question-tokens=200 --output-tokens=300
```
Prices the same N requests three ways: no caching, caching within the cache lifetime (1 write, then reads), and caching when the cache has expired before every request (all writes). This is what the video shows.

## Measure your real bill
```bash
export ANTHROPIC_API_KEY=...   # your own key
node cache-bill.js --max-usd=1
```
Options: `--model=claude-haiku-5-5` · `--n=10` (questions) · `--context=samples/context` (a file or a folder) · `--questions=samples/questions.txt` · `--max-tokens=120` · `--max-usd=1` · `--fake` (offline dry run, no key, not real numbers) · `--out=results`

- **Spend cap:** before every request it estimates the worst case and stops if the total would pass `--max-usd`.
- **No silent misses:** in run B, every request after the first that doesn't read the cache prints a `!` line.
- **Raw numbers kept:** each run saves the full `usage` of every request to `results/<time>.json`, so the table can be checked.
- **Prices:** `prices.json` was copied from the official pricing page on the date in `_checked`. Check it again before you trust a result.

The sample context is the source of [spend-check](https://github.com/Abduljebar49/spend-check), an earlier build from the channel (MIT).

## Test
```bash
npm test
```
No dependencies; needs Node 18 or newer.

MIT licence.
