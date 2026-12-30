# VisualGuard design token type corpus v1

The fictional cases in `fixtures/evaluation/design-type-corpus-v1/corpus.json` provide explicit before and after themed token inventories plus usage expectations. Expected diagnostics and unavailable evidence labels are authored in the fixture independently of `compareDesignTokenTypes`. Cases cover aliases resolved to terminal types, equal token names in independent themes, two distinct affected keys ending at the same type, stable types, a corrected head, missing terminal type evidence and an incomplete theme inventory. The corpus concerns declarations only; it uses no screenshots, browser rendering or inferred visual impact.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/design-type-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test requires the exact five case IDs and matches full diagnostic identities one to one, including theme, usage coordinate, key, terminal keys and all type labels. Two supported diagnostics yield 2 true positives, 0 false positives and 0 misses: precision is 2/2 = 1 and recall is 2/2 = 1. A changed key label is checked separately and yields 0 true positives, 2 false positives and 1 miss, demonstrating identity-sensitive matching; both real affected keys resolve to `dimension`, so matching by final type alone would conflate them. Three unavailable usages are counted separately (two missing terminal type labels and one incomplete theme); they are excluded from precision and recall, and the test checks they do not become mismatch diagnostics.

This is a small offline comparator check over fictional declarations. It does not measure VisualGuard model quality, real-world prevalence, rendering or visual outcomes, nor does it establish provenance. The companion evaluation data, quality floors and CI policy remain untouched and open for their owners; these corpus scores set no threshold.
