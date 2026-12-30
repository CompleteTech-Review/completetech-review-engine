# VisualGuard visual variant cohort corpus v1

`fixtures/evaluation/visual-variant-cohort-corpus-v1/corpus.json` is a versioned,
offline replay of `assessVisualSnapshotMatrix` for a rollout that changes multiple
variants of the same stories. Each case supplies its own expected variant inventory,
outcomes and promotion labels. Promotion identity includes the case, all four variant
coordinates (story, viewport, theme and browser), finding fingerprint and resulting
evidence level. Completeness and each variant status are asserted separately from the
promotion score.

The corpus includes a verified failure correlated to two findings, a passing browser
namesake, stale-only data, a missing variant, conflicting duplicate outcomes with
different baseline verification, and a fully passing clean matrix. The two theme
attribution cases move one verified failure from dark to light while retaining one
promotion in each case; the perturbation check changes a theme label and detects the
attribution error even though the aggregate promotion count is unchanged.

Run from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/review exec vitest run test/visual-variant-cohort-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The local replay has 5 true positives, 0 false positives and 0 misses: precision is
5/5 = 1 and recall is 5/5 = 1. The deliberate theme-label perturbation yields 4 true
positives, 1 false positive and 1 miss: precision and recall are both 4/5 = 0.8. The
fixture also checks completeness independently for all seven cases, including all
incomplete and clean controls.

These scores describe only this small synthetic replay against the existing offline
matrix evaluator. They do not measure browser execution, screenshot generation,
real-world VisualGuard quality or floor selection, and they do not establish trusted
CI provenance. No per-agent floor or regression threshold is set here; corpus breadth,
quality target and any gate remain decisions for the project owners.
