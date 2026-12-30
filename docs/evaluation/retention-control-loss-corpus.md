# DataSteward retention control loss corpus v1

This synthetic, hand-labeled corpus replays `assessRetentionPathCoverage` and
`compareRetentionPathRegressions` over paired before and after inventories in
`packages/evidence/test/fixtures/evaluation/retention-control-loss-corpus-v1/corpus.json`.
Asset identities stay stable while source file locations change. The cases cover a
surviving asset losing only its deletion path, a second asset losing both controls,
an asset that was already uncovered, a restored path, and an incomplete inventory
whose absent controls remain unavailable evidence. Expected labels are authored in
the fixture independently of helper output.

Coverage is first projected for each revision, then the regression helper compares
matching repository and asset identities. Observed control losses and indeterminate
controls are matched one to one within each case. A changed expected control label
produces one false positive and one miss; duplicate observations cannot reuse an
expected label. Clean controls are counted separately from unavailable evidence.
The explicit `dataRecordsRequired: false` fixture assertion documents that these
control comparisons need no data records.

## Local rerun

From the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/retention-control-loss-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Measured results

For corpus v1, verified control losses have 3 true positives, 0 false positives,
and 0 misses: precision is 3/3 (1.00) and recall is 3/3 (1.00). The precision
denominator is 3 observed loss labels; the recall denominator is 3 expected loss
labels. The two unavailable controls are scored separately: 2 true positives, 0
false positives, and 0 misses, giving precision 2/2 (1.00) and recall 2/2 (1.00).
Five controls are clean and remain outside the loss and unavailable counts. A
perturbed expected label yields 0/1 precision and 0/1 recall, demonstrating one
extra result and one miss.

## Evidence ceiling and limits

This measures only offline deterministic coverage and regression helpers against
synthetic, caller-normalized inventories. The helpers do not authenticate inventory
completeness, verify asset identity or control semantics, inspect data records,
confirm a deletion, or establish production behavior. `model_inferred` remains the
evidence ceiling. This is not a model or full DataSteward quality evaluation and
sets no quality floor or CI gate. The companion `completetech-review-evals`
repository and any live or independently verified inventory evidence remain outside
this replay.
