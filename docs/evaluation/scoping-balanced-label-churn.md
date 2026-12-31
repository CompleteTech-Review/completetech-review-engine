# Balanced scoping label churn

`fixtures/evaluation/scoping-balanced-label-churn-v1/corpus.json` is a fictional
three case corpus covering an analytics platform, an offline field research app,
and a records archive. Each project has its own answers and support sets, while
requirement IDs (`r1`–`r3`) and contradiction IDs (`c1`–`c2`) repeat locally across
cases. No participant records are present.

The focused replay test loads the fixture with `loadScopingCorpus` and compares
synthetic baseline and candidate labels with `compareScopingReleaseCaseDeltas`.
The baseline misses `r1` and fails to catch `c1` in the field research case. The
candidate instead misses those same local IDs in the analytics case, recovering
them in field research. Analytics takes one extra round and field research takes
one fewer; the records archive is unchanged. The test independently asserts the
exact case-local deltas and that aggregate requirement coverage, contradictions
caught, and rounds all change by zero under zero tolerance.

The test also shuffles case and outcome order, then removes the candidate outcome
for the records archive. Measured cases with no change retain empty delta arrays;
the case without an outcome has `null` deltas and rounds, and the aggregate
comparison is incomparable. This exercises existing comparison semantics and
makes no release acceptance claim. The fixture and labels are synthetic; they do
not validate label truth or establish a release or rubric regression gate.

Run the focused offline check from the repository root:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/scoping-balanced-label-churn.test.ts --maxWorkers=1
```
