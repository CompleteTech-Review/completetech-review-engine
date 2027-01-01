# VisualGuard theme terminal exchange corpus v1

`fixtures/evaluation/theme-terminal-exchange-corpus-v1/corpus.json` contains two hand-labeled synthetic cases for `compareDesignTokenAliasRetargeting`. The seeded case exchanges the terminal destinations of two used aliases while preserving the theme's terminal key set. It also includes a second unchanged theme, two consumers of one shared intermediate alias, and a longer chain that still reaches its original terminal. A missing reference and an alias cycle are labeled as unresolved observations; neither is counted as a confirmed retarget. The clean case lengthens an alias chain without changing its terminal identity.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/theme-terminal-exchange-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires the exact two case IDs and matches full terminal diagnostic identities one to one within each case, including theme, theme file, usage file and line, used key, and both terminal keys. The seeded case contributes two expected retargets; the clean case contributes none. Across both cases there are 2 true positives, 0 false positives, and 0 misses, so precision is 2/2 = 1 and recall is 2/2 = 1. Unresolved observations are matched separately: 1 missing reference and 1 cycle. They are excluded from both scoring denominators. A deliberately changed expected usage key scores 1 true positive, 1 false positive, and 1 miss: precision is 1/2 = 0.5 and recall is 1/2 = 0.5.

This is an offline measurement over fictional inventories. It does not measure VisualGuard model quality or real-world prevalence, and it sets no quality floor or CI gate. External evaluation datasets and owner decisions about quality targets remain open.
