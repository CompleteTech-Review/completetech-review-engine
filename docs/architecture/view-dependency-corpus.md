# Migration view dependency corpus

`fixtures/evaluation/view-dependency-corpus-v1/corpus.json` is a versioned,
offline corpus for `compareMigrationViewDependencies`. Each clean case carries
complete before and after column inventories and dependency edges, explicit
rename mappings, migration source coordinates, and hand-labeled findings. A
finding label includes the full retained view identity and the full missing
base-column identity, including schemas, so matching cannot collapse equal
names from different schemas.

The cases cover two views sharing a removed column, explicit rename continuity,
a removed view, a retained view rewired to a surviving column, identical view
and relation names across schemas, and a removed column with no retained view
edge. The last case guards against treating a column removal by itself as a
view finding. The replay also rejects incomplete before or after column
inventories and incomplete before or after dependency inventories. These
incomplete-input checks are outside the measured clean-case score.

## Local replay

Run the focused corpus test from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/view-dependency-corpus.test.ts --maxWorkers=1
```

In the recorded local replay, all six clean cases matched their labels. There
were three true positive labels, zero false positives, and zero false
negatives: precision 1.0 and recall 1.0. A deliberately changed missing-column
label scored one true positive, one false positive, and one false negative
(precision 0.5, recall 0.5). The four incomplete inventory checks rejected the
inputs as expected.

This is a small synthetic corpus, not an external benchmark. It does not set
thresholds or release gates and does not establish caller dependency extraction
quality, live database behavior, or SQL parsing behavior.
