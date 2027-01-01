# Token theme type resolution evaluation corpus v1

The fictional cases in `fixtures/evaluation/theme-type-resolution-corpus-v1/corpus.json` measure `validateTokenThemeTypeParity` at one revision per case, using `base` as the reference theme. The first case follows a shared token through aliases to a `color` terminal in the reference and high contrast themes, while the dark theme ends at a `dimension` terminal. High contrast uses a different terminal key, so type compatibility is determined from resolved declarations rather than token names. Two source locations repeat the mismatch. A separate usage has an unresolved alias chain in dark. The corrected revision makes dark resolve to `color` through its own terminal key.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-type-resolution-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test pins complete mismatch identities independently, including reference and affected theme, source location, usage key, terminal keys and both types. The mismatch revision has 2 true positives, 0 false positives and 0 misses: local precision is 2/2 = 1 and local recall is 2/2 = 1. The corrected revision has no mismatch labels or observations. Replacing a pinned usage key with a wrong label produces 0 true positives, 2 extras and 1 miss, demonstrating one-to-one occurrence matching. The unresolved dark-theme chain is one unavailable case and is reported separately from precision and recall.

This is a small offline fixture check over fictional declarations. It does not measure real-world prevalence, visual outcomes, model quality or provenance. External evaluation data and quality floors remain unchanged and open for their owners; this corpus sets no threshold.
