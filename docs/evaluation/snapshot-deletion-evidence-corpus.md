# dbt snapshot deletion evidence corpus v1

The [hand-labeled fixture](../../fixtures/evaluation/snapshot-deletion-evidence-corpus-v1/corpus.json)
pairs two historical snapshot requirements, `snapshot.alpha.customers` and
`snapshot.beta.customers`, with synthetic current deletion records. The
[replay](../../packages/evidence/test/snapshot-deletion-evidence-corpus.test.ts)
calls `reviewDbtSnapshotDeletionCoverage` directly. Run it from the repository
root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/snapshot-deletion-evidence-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Cases

Each package has seven variants. The replay pairs every alpha variant with every
beta variant and runs each pair with both values of the inventory-wide
`evidenceComplete` flag. That gives 98 cases. Each case also runs with requirements
reversed, observations reversed, and both reversed. These repeats check identical
reports and add no observations to the score.

| Variant                            | Complete inventory    | Incomplete inventory  |
| ---------------------------------- | --------------------- | --------------------- |
| Clean, including historical rows   | `covered`             | `unknown-evidence`    |
| Clean with agreeing duplicates     | `covered`             | `unknown-evidence`    |
| Seeded omission of a path          | `missing-path`        | `unknown-evidence`    |
| Seeded omission of historical rows | `current-only`        | `unknown-evidence`    |
| Seeded omission of current rows    | `no-current-coverage` | `unknown-evidence`    |
| History coverage unspecified       | `unknown-history`     | `unknown-evidence`    |
| Contradictory duplicates           | `conflicting-records` | `conflicting-records` |

Alpha's conflicting records disagree only on historical coverage. Beta's disagree
only on the path. All duplicate sources must survive in file and numeric line
order, even when the path appears only once in the report.

## Local results

Each observed assessment consumes at most one expected label. Matching uses the
case, full dbt ID, status, sorted paths, every source file and line, and
`model_inferred` evidence level. Precision divides matches by observations.
Recall divides matches by expected labels.

| Measurement                            | Matches | Extras | Misses | Precision |  Recall |
| -------------------------------------- | ------: | -----: | -----: | --------: | ------: |
| All assessment labels                  |     196 |      0 |      0 |   196/196 | 196/196 |
| Known gaps only                        |      42 |      0 |      0 |     42/42 |   42/42 |
| Known gaps after each attribution swap |      40 |      2 |      2 |     40/42 |   40/42 |

Only `missing-path`, `current-only` and `no-current-coverage` count as gaps.
The 28 covered and 126 uncertain or conflicting assessments contribute only to
the first row. In the complete case where both packages cover current rows only,
the test swaps their source lines, paths or package-qualified IDs one field at a
time. Each swap preserves the status counts and loses both matches. Repeating
one package's assessment in place of the other yields one match, one extra and
one miss on that pair.

These combinations reuse synthetic records. The scores describe the offline
helper on supplied evidence only. They cannot verify inventory completeness,
warehouse contents, actual deletion or DataSteward performance. The external
`completetech-review-evals` corpus, owner-set quality targets and regression
gates remain outside this evaluation.
