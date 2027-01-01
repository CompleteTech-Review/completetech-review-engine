# dbt disabled target corpus v1

`fixtures/evaluation/dbt-disabled-target-corpus-v1/corpus.json` contains three
synthetic before/after manifest pairs hand-labeled by complete target identity.
The Vitest replay calls `compareDbtTestDisabledRegressions` directly; it does not
run dbt or infer test execution. The labels preserve model IDs, optional column
names, disabled test IDs, remaining enabled test IDs, effective coverage, model
enabled state, and the helper's `model_inferred` evidence level.

The cases cover a disabled test spanning two models, independent model and column
targets, an enabled test that remains for one column target, a test moved between
active and disabled sections without an effective state change, a test whose
dependency changes while it is disabled, and source plus missing-enabled-state
evidence. Stable IDs are compared; display names do not combine distinct tests.
Missing enabled state is diagnosed and does not establish a transition. Known
source references are not unresolved model dependencies.

The five complete affected-target labels match one to one: **5 true positives,
0 extras, and 0 misses**. Local precision is `5/(5+0) = 1.00`; local recall is
`5/(5+0) = 1.00`. A deliberately corrupted remaining-coverage ID yields 0 true
positives, 1 extra, and 1 miss, for precision `0/1` and recall `0/1`.

One case carries incomplete enabled-state evidence for a separate test. That
unknown transition is unavailable and is not inferred or counted as a finding;
the independently complete transition in that same case remains in the local
score. These local synthetic metrics do not measure real dbt execution, an agent,
a provider, production behavior, external evaluation results, or a quality floor.
No production code, external evaluation, or quality threshold is changed.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-disabled-target-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
