# Restic filter eligibility corpus v1

The [synthetic corpus](../../fixtures/evaluation/restic-filter-eligibility-corpus-v1/corpus.json)
pairs each policy and inventory with a hand-written assessment and finding list.
Vitest passes only the inputs to
[`reviewResticFilterGroupAlignment`](../architecture/restic-filter-group-alignment.md).

## How the labels were chosen

First restrict membership to repository `vault-a`, policy `nightly`, revision
`r7` and group `data`. Four more rows named `s1` each differ in one of those
fields. All four would pass even the strictest tag filter, so joining on
snapshot ID alone would hide the regression.

Within that scope, host `alpha` selects `s1, s3, s4` and path `/db` selects
`s1, s2, s4`. Their intersection leaves `s1` (blue, daily) and `s4` (weekly,
green). With the same inventory and keep count of two, only the tag clause
changes.

| Case              | Required tags   | Eligible IDs | Status           |
| ----------------- | --------------- | ------------ | ---------------- |
| `any-tag-aligned` | daily or green  | s1, s4       | `aligned`        |
| `daily-partial`   | daily           | s1           | `partial`        |
| `all-tags-empty`  | daily and green | none         | `filtered-empty` |

Requiring green as well as daily removes the last eligible member. Switching
only the path to `/logs` admits `s3`, giving another partial group. In the
independent clean inventory, host `delta` and the allowed paths and tags select
`c1` and `c2` across two paths. The known empty inventory has zero members,
zero eligible IDs and no finding. The filtered group still has four members
and emits a finding.

Three cases are checked separately and excluded from both denominators.

- `unresolved` has supplied rows but membership is unresolved. Both counts
  and the ID list are null, with no finding.
- `incomplete` retains the observed match `s1` with an unknown assessment
  and an `incomplete-inventory` reason.
- `unknown-tags` has four members but null eligibility and the
  `unknown-filter-semantics` reason. Both unknown assessments emit an
  `unknown` finding.

## Local replay

From the repository root with Node 24 and installed dependencies, run

```sh
pnpm --filter @ctr/evidence exec vitest run test/restic-filter-eligibility-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

One scored label includes the case ID, full assessment and exact finding list,
including an empty list for controls. The test checks scope, source, counts,
sorted eligible IDs, status, uncertainty reasons and evidence attribution.
Each expected label can match once. Precision divides exact matches by observed
labels and recall divides them by expected labels. A zero denominator yields
`null`.

| Replay                                        | Matches | Extras (FP) | Misses (FN) | Precision |  Recall |
| --------------------------------------------- | ------: | ----------: | ----------: | --------: | ------: |
| Six conclusive cases                          |       6 |           0 |           0 |   6/6 = 1 | 6/6 = 1 |
| Replace s1 with s2 in the daily partial label |       5 |           1 |           1 |       5/6 |     5/6 |

The substituted snapshot matches the path and daily tag but has host `beta`.
Checking the count alone would miss this error.

These measurements cover only synthetic, caller-normalized inputs and
`model_inferred` configuration evidence. The replay runs no backup software
and contacts no services. It cannot verify retention, recovery or specialist
model quality. It sets no agent floor or CI policy.
