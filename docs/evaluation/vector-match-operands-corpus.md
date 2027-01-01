# SignalWatch vector match operand corpus v1

`fixtures/evaluation/vector-match-operands-v1/corpus.json` is a synthetic,
offline corpus for `checkPrometheusVectorMatchLabels`. It runs the production
checker directly in Vitest against caller-normalized base and head observations.
The eight cases cover left-only, right-only and simultaneous operand losses, a
new match on a retained rule, ordinary output-label removal, a loss already
present in base, same-named alert and recording rules, and a dynamic operand
alongside an independent definite loss.

Each diagnostic is labeled by full rule identity (`ruleset`, `group`, `kind`,
`name`), match ID, side and label. The test uses one-to-one exact matching, so an
extra observation cannot satisfy multiple expected labels. Across the eight
cases, the checker produced 8 true positives, 0 false positives and 0 false
negatives: precision 1.00 and recall 1.00. The three cases with no expected
diagnostics had 0 false positives. The mixed dynamic case retained its
`dynamic_labels` unassessed entry and still reported the independent definite
loss.

The test invokes only the normalized observation checker. It does not parse or
evaluate PromQL. These measurements apply only to this small synthetic corpus;
they do not establish inventory completeness, input provenance, runtime behavior,
production accuracy, or SignalWatch's live review quality. Owner-approved
evaluation floors and release gates are outside this change.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/vector-match-operands-corpus.test.ts --maxWorkers=1
```
