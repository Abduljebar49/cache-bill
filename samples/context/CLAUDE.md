# spend-check

Node CLI (no dependencies). Entry: `spend-check.js`. Tests: `npm test` (node:test, files in `test/`).

## Rules
- Never change money or date parsing without adding a test with the exact row that motivated it.
- Never skip a row silently: report it in `problems`.
- Check totals against the hand-calculated numbers in `test/` before saying something works.
