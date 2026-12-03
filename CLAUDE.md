# cache-bill

Node CLI (no dependencies). Entry: `cache-bill.js`. Tests: `npm test` (node:test, files in `test/`).

## Rules
- Never change a price or the cost formula without a test with hand-calculated numbers.
- Prices come from the official pricing page only; update `_checked` when you change them.
- Never hide a cache miss or a stopped run: print a `!` line.
- Fake runs must always say FAKE; never present them as real numbers.
