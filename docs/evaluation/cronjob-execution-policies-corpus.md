# InfraSentry CronJob execution policies corpus v1

<!-- ctr-key: CTR-E15-F16-T06 -->

[The fixture](../../fixtures/evaluation/cronjob-execution-policies-corpus-v1/corpus.json)
contains seven synthetic pairs of normalized Helm renders. The replay passes each
pair to both the [concurrency](../architecture/helm-cronjob-concurrency.md) and
[suspension](../architecture/helm-cronjob-suspension.md) helpers. It takes suspension
observations from the same documents, keyed by template path and document index.
A present spec with no `suspend` field confirms the default `false`. A missing spec
leaves suspension unassessed.

## Scored pairs

In `allow-and-suspend`, the two `archive` CronJobs swap document indexes as they
move from `templates/archives.yaml` to `templates/backups.yaml`. The other template,
`templates/cleanup.yaml`, reuses those indexes.

| CronJob         | Concurrency       | Suspension             | Expected changes |
| --------------- | ----------------- | ---------------------- | ---------------- |
| `blue/archive`  | Forbid → Allow    | false → true           | Both             |
| `green/archive` | Replace unchanged | true → false           | Neither          |
| `blue/prune`    | Forbid → Replace  | false unchanged        | Concurrency only |
| `blue/rotate`   | Forbid unchanged  | omitted (false) → true | Suspension only  |

In `defaulted-policies`, `digest` moves from an omitted policy (Allow) to Forbid,
`sync` moves from Replace to an omitted policy, and `sweep` switches from Replace
to Forbid while remaining suspended. The clean pair `resume-and-defaults` resumes
`east/invoice` with Forbid unchanged and makes the Allow and false defaults
explicit for `west/invoice`. Only a new suspension produces a suspension label.

## Unscored pairs

The incomplete head and failed base each produce `render-unavailable` in both
helpers. The suspension result also records the affected revision and its
completeness. Two complete pairs have insufficient evidence for comparison.
One has a duplicate identity with two source locations. The other has an unknown
policy in the head and no suspension observation in the base. The replay checks
these diagnostics, duplicates and unassessed records separately. All four pairs
must emit no changes and are excluded from both scores and the clean count.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/cronjob-execution-policies-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches hand-written labels one to one within each pair and helper.
Exact identity includes API version, kind, namespace, name, classification,
before and after values, concurrency default flags, both template paths and
document indexes, and evidence level. Precision is matches divided by emitted
changes. Recall is matches divided by expected changes.

| Helper      | Matches | Extras | Misses | Precision | Recall |
| ----------- | ------: | -----: | -----: | --------: | -----: |
| Concurrency |       5 |      0 |      0 |      1.00 |   1.00 |
| Suspension  |       2 |      0 |      0 |      1.00 |   1.00 |

In separate checks on `allow-and-suspend`, substituting a concurrency document
index or a suspension template path leaves one match, one extra and one miss
for that helper. Precision and recall each fall to 0.50. A repeated result
counts as an extra.

These measurements cover only the local helpers and synthetic inputs. Evidence
is capped at `static_tool`. The replay runs no Helm commands or cluster workloads
and cannot establish whether jobs ran, overlapped or missed a schedule.
The external `completetech-review-evals` repository, per-agent quality floor and
regression gate remain unchanged.
