# Dependency identity corpus v1

`fixtures/evaluation/dependency-identity-corpus-v1/corpus.json` holds fictional
monorepo inputs for `normalizeDependencyReviewDelta`. Each case independently
labels the expected outcome (`delta`, `partial`, or `reject`) and full change
tuples (`ecosystem`, `packageName`, `manifest`, `action`, `version`, `source`).

Cases cover:

- A scoped npm package (`@aurora/ui-kit`) appearing in multiple manifests with
  an addition, a removal, and a simultaneous replacement (`removed` + `added`).
- An equal package name (`core-util`) occurring in distinct ecosystems (`npm`,
  `pypi`, `cargo`) across separate manifests.
- Exact duplicate rows collapsing to one tuple each.
- Shuffled input rows normalizing deterministically across reversed replays.
- A complete empty change set representing a verified clean comparison.
- A source conflict within a single `(ecosystem, packageName, manifest, action)`
  identity, rejected without returning a usable delta.
- Different revisions in both the envelope binding and a single change row,
  rejected without returning a usable delta.
- Partial inventories (`complete: false`) with visible changes and with zero
  changes, neither of which counts as clean.

The Vitest replay in
`packages/evidence/test/dependency-identity-corpus.test.ts` checks the exact
version 1 case ID set, verifies conflicts and revision mismatches throw without
producing a delta, checks that incomplete results remain `complete: false` and
never count as clean, matches independently authored full tuples one to one,
and rejects a deliberately wrong label.

Unavailable cases are reported separately and excluded from precision and recall
denominators:

| Metric                     | Value |
| -------------------------- | ----- |
| Complete cases scored      | 5     |
| Complete clean cases       | 1     |
| True positives (tuples)    | 13    |
| False positives (tuples)   | 0     |
| Misses (tuples)            | 0     |
| Precision (complete cases) | 1.0   |
| Recall (complete cases)    | 1.0   |
| Unavailable cases          | 5     |
| Rejected cases (conflicts) | 3     |
| Partial/incomplete cases   | 2     |

Replacing one observed tuple with an incorrect ecosystem label produces 12 true
positives, 1 false positive, and 1 miss (precision and recall `12/13`).
Replacing one expected source label on `scoped-multi-manifest` produces 3 true
positives, 1 false positive, and 1 miss (precision and recall `3/4`).

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dependency-identity-corpus.test.ts --maxWorkers=1
```

This evaluation note does not infer dependency severity, query a package
registry, implement a provider parser, set a quality floor, or change production
code. It measures only the offline normalizer against this fictional corpus.
