# Design token deprecation attribution corpus

Version 1 is a synthetic, offline before/head replay of `compareDesignTokenDeprecations` in
[`fixtures/evaluation/token-deprecation-attribution-corpus-v1/corpus.json`](../../fixtures/evaluation/token-deprecation-attribution-corpus-v1/corpus.json).
It covers a retained usage whose alias terminal becomes deprecated after moving to a new
line, a new usage of an already deprecated token, an unchanged preexisting deprecation,
identical token keys in separate themes, a corrected alias chain, an alias cycle, and an
incomplete theme. Labels include stable usage ID, theme, location, status and deprecated
key where the comparator supplies one. The test uses normalized snapshots only; it does
not install themes or render a browser.

The four conclusive expected findings replay as 4 true positives, 0 extras and 0 misses:
local precision is `4/4 = 1.00` and recall is `4/4 = 1.00`. The cycle and incomplete-theme
findings are unresolved and are reported separately; neither enters the precision or
recall denominators. Moving the retained usage while preserving its ID leaves it classified
as newly deprecated, with one such regression, rather than turning it into a new use.
Duplicate outputs cannot satisfy separate labels because scoring consumes each expected
label once.

Run the focused replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/token-deprecation-attribution-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These measurements apply only to the seeded normalized observations and the local
comparator. They do not set an external evaluation floor or release threshold.
