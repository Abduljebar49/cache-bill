# spend-check

What did my AI APIs cost me this month? Point `spend-check` at a folder of usage CSV exports (DeepSeek, fal.ai, ElevenLabs, OpenAI, anything with a date column and a cost column) and it prints this month's spend per provider, the total, and a warning if you're over budget.

Built on camera for the Build Bill Break video "Claude Code for Beginners".

## Use
```bash
node spend-check.js ./samples --month=2026-11 --budget=15
```
- One CSV per provider; the file name is the provider name (`fal.csv` → `fal`).
- Handles comma or semicolon files, `2026-11-03` / `11/03/2026` / `03.11.2026` dates, and `$1,204.50` / `1,23` amounts.
- Prints a `!` line for any file or row it couldn't read, so nothing is skipped silently.
- Exits with code 1 when you're over budget (handy in scripts).

The `samples/` folder holds made-up example exports. Replace them with your own (strip account IDs first).

## Test
```bash
npm test
```

MIT licence.
