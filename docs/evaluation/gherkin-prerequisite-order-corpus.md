# Gherkin prerequisite order corpus v1

`fixtures/evaluation/gherkin-prerequisite-order-corpus-v1/corpus.json` contains
hand-authored labels for `compareGherkinStepOrderDelta`. The seeded example
reverses setup, action and outcome steps while retaining scenario and step IDs
and both authorized requirement references. A neighboring scenario has its own
authorized target and inversion; the test checks that its evidence is not
attached to the two-target scenario. The clean example shifts source lines,
adds unrelated steps and includes an `And` with an unknown inherited keyword,
without reordering either retained scenario's step IDs.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/gherkin-prerequisite-order-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite compares labeled observations one to one, including scenario ID,
ordered step pair and authorized requirement identities. It also verifies that
duplicate observations cannot consume one label twice. The four seeded labels
matched with 4 true positives, 0 false positives and 0 misses (precision 1.0,
recall 1.0). Swapping each observed scenario attribution with the neighboring
scenario produced 0 true positives, 4 false positives and 4 misses (precision
0, recall 0).

The helper reports pairwise order changes for stable step IDs; it does not
interpret whether a permutation is semantically invalid. The labels encode the
prerequisite interpretation for this synthetic example. `resolvedKeyword` does
not affect comparison, so the unresolved inherited `And` case only establishes
that this input does not create an order observation. These local synthetic
scores do not establish quality on real repositories, parse feature files,
validate prerequisite semantics, run Gherkin tests, or change runtime policy or
quality thresholds.
