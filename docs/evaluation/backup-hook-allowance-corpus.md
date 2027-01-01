# RecoveryGuard backup hook allowance corpus v1

The [offline corpus](../../fixtures/evaluation/backup-hook-allowance-corpus-v1/corpus.json)
pairs seven synthetic inputs to [`reviewVeleroBackupHookBudget`](../architecture/velero-backup-hook-budget.md)
with independently authored assessment labels. All times are in seconds.

| Case ID                                     | Expected backup assessment                                                                                                                           |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `combined-pre-post-overrun`                 | Each hook fits alone. Pre timeouts of 30 and 12 plus a post timeout of 19 total 61, one second over the allowance.                                   |
| `exact-allowance`                           | Reducing the post timeout to 18 brings the total to exactly 60, within allowance.                                                                    |
| `same-name-across-namespaces-and-revisions` | The same `api` workload and `sync` hook IDs yield 70/60 in sales r2, 44/60 in sales r1 and 20/30 in support r2. Only sales r2 exceeds its allowance. |
| `unrelated-and-parallel-hooks`              | Only the worker's 5-second pre hook contributes. A parallel hook and matches in another workload or cluster leave its status and reasons unchanged.  |
| `missing-duration`                          | A missing post timeout preserves the 22-second pre total with status `unknown`.                                                                      |
| `unknown-selection`                         | Uncertain pre selection preserves the 14-second post total with status `unknown`.                                                                    |
| `both-uncertainties`                        | Both reasons remain visible and status stays `unknown` even though known hooks total 46 against 40.                                                  |

## Scoring and results

The [Vitest suite](../../packages/evidence/test/backup-hook-allowance-corpus.test.ts)
requires the exact set of unique case IDs. Within each case it consumes each
matching label once. A match includes cluster, revision, namespace, workload,
allowance, phase totals, combined total, status, every contributor's ID, phase
and timeout, uncertainty reasons, evidence level, source and attribution.
Reversing targets and hooks preserves the assessments. The suite also checks
that the input stays unchanged.

The four scored cases produced **6 true positives, 0 extras and 0 misses**.
Each correct workload assessment counts once, including the two
`possible-overrun` and four `within-allowance` results. Precision was 6/6
(matches per returned assessment) and recall was 6/6 (matches per expected
assessment), both **1.00**. The three unavailable cases matched all three
`unknown` labels separately and contributed to neither denominator.

Changing just the expected revision, evidence attribution or contributing
hook ID in the overrun case produced one miss and one extra each time
(precision 0, recall 0). Duplicating the output produced one match and one extra.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/backup-hook-allowance-corpus.test.ts --maxWorkers=1
```

These scores cover only caller-supplied backup declarations. They establish
neither actual hook execution nor recoverability. [Restore hook deadlines](../architecture/velero-restore-hook-budget.md)
are evaluated separately. This exercise uses no cluster, model or external
dataset and sets no per-agent quality floor or CI gate.
