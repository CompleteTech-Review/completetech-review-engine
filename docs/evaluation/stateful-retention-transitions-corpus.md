# InfraSentry StatefulSet claim retention transitions v1

Run the offline evaluation from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/stateful-retention-transitions-corpus.test.ts --maxWorkers=1
```

## Coverage

The [fixture](../../fixtures/evaluation/stateful-retention-transitions-corpus-v1/corpus.json)
contains four seeded cases and two clean controls hand-labeled before replay.
Both namespaces have an `apps/v1` StatefulSet named `db`. The template path
changes and the documents switch indices. Blue retains `data`, adds `logs` and
removes `wal`. Green keeps `cache` and `index` in a different order.

The seeds cover deletion alone, scale-down alone, both fields moving to
`Delete`, and opposite changes within each workload. In the last case only
`blue/db.whenDeleted` and `green/db.whenScaled` become `Delete`. The controls
cover equivalent defaults, existing `Delete` values and reversals to `Retain`.

A separate matrix varies `whenDeleted` and `whenScaled` independently on
`blue/db`, keeping `green/db` unchanged. Each field can be omitted, `Retain`
or `Delete` on each side. Two omissions on one side omit the whole policy.
For all 9 × 9 ordered pairs, the test resolves omissions to `Retain` and
expects one observation per effective `Retain` to `Delete` change. This gives
49 pairs with no transitions, 28 with one and 4 with two.

## Local results

The suite matches each observation to one unused label in the same case by
resource identity including namespace, field, default flags, both source
locations and the ordered claim names and states. It also checks the transition
code, direction, chart, revisions, evidence level and absence of diagnostics.
Precision counts matches over observations. Recall counts matches over labels.

| Replay                                   | Matches | Extras | Misses | Precision | Recall |
| ---------------------------------------- | ------: | -----: | -----: | --------: | -----: |
| Hand-labeled cases                       |       6 |      0 |      0 |      1.00 |   1.00 |
| Generated matrix                         |      36 |      0 |      0 |      1.00 |   1.00 |
| Hand-labeled cases with attribution swap |       4 |      2 |      2 |       4/6 |    4/6 |

The negative control swaps one part of the two opposite observations at a
time, keeping the observation count fixed. Swapping fields, resources, source
locations, claim lists or default flags gives the same drop. Replacing one of
the two observations in `seeded-both-fields` with a copy of the other gives
one match, one extra and one miss for that case.

These results cover only [`compareHelmStatefulClaimRetention`](../architecture/helm-stateful-claim-retention.md)
on complete, comparable synthetic renders with supported policies. The
`static_tool` evidence cannot establish actual volume or data loss. The replay
runs no Helm commands, cluster operations or specialist model. Runtime code,
`completetech-review-evals`, quality thresholds and regression gates remain
unchanged. Run the focused command after fixture edits because the evidence
package's Turbo test cache inputs omit this fixture.
