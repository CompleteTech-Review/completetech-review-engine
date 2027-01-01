# VisualGuard required theme override corpus v1

The fictional PR cases in `fixtures/evaluation/required-theme-override-corpus-v1/corpus.json` replay `compareDesignTokenThemeCoverage` against independently authored labels. The cases cover a dropped explicit required override and a retained unusable declaration, plus a removed base token, an optional theme, an override retained under another required theme, a removed required theme, and incomplete base and theme inventories. Two distinct full token paths share the leaf name `surface`, so matching the path is necessary to identify the dropped declaration.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/required-theme-override-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches full diagnostic identity by path, theme, and diagnostic kind. The three complete positive labels produce 3 true positives, 0 false positives and 0 misses: local precision is 3/3 = 1 and recall is 3/3 = 1. Swapping the expected theme on the dropped-override label without changing the label count produces 0 true positives, 1 false positive and 1 miss, demonstrating that counts alone do not pass the identity check. The two incomplete cases are inconclusive and reported separately; they are excluded from precision and recall.

This small offline evaluation uses caller supplied fictional declarations. It does not evaluate model behavior or real world prevalence, establish provenance, inspect rendered interfaces, or establish visual correctness. The comparator does not infer fallback behavior or make visible rendering claims. No quality floor, production behavior, or external evaluation is changed by these results.
