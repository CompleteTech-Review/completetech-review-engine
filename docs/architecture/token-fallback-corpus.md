# Design token fallback corpus v1

`fixtures/evaluation/token-fallback-corpus-v1/corpus.json` is a versioned,
offline synthetic replay for `evaluateDesignTokenFallbacks`. The paired light and
dark snapshots retain the same usage coordinates and remove `accent` from both
themes in the edited snapshot. Their ordered fallback chains cover a resolved
alias, a literal before a broken reference, a missing first reference rescued by
a later alias, and chains that are exhausted. An unaffected `surface` primary
checks that removal is scoped to the edited token.

The replay independently checks selected fallback status, index, and alias where
available. It scores exact exhausted labels by theme and usage coordinates with
one-to-one matching; a deliberately wrong theme label is the negative control.
An incomplete theme inventory, an absent theme, and unsupported fallback syntax
are asserted as uncertain and are excluded from clean-case scoring.

Run the local replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/token-fallback-corpus.test.ts --maxWorkers=1
```

The synthetic case measures the current evaluator against these authored
examples. It does not measure external corpora, set thresholds, or establish a
release gate. Input normalization and whether a theme inventory is complete
remain caller responsibilities.
