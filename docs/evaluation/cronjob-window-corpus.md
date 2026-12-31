# InfraSentry Helm CronJob active window corpus v1

[Eight synthetic PRs](../../fixtures/evaluation/cronjob-window-corpus-v1/corpus.json)
pair complete, normalized Helm renders by revision ID. Each case carries
independent labels for findings, assessments and diagnostics. The
[active window comparator](../architecture/helm-cronjob-active-window.md)
checks whether a `Forbid` job's active deadline newly exceeds its supplied
fixed interval. A conflict means a later run **may** be skipped.

| Workload         | Seeded edit                                                                           | Control                                                      |
| ---------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `orders/sweep`   | Raise the deadline from 240 to 301 seconds on a 300-second interval.                  | Raising it to exactly 300 seconds stays within the interval. |
| `reports/rollup` | Shorten the interval from 900 to 300 seconds with a 600-second deadline.              | Reversing the same two renders repairs the schedule.         |
| `catalog/sync`   | Switch from `Allow` to `Forbid` with a 660-second deadline and a 600-second interval. | The baseline allows concurrent jobs.                         |

The deadline PR swaps the two `sweep` jobs between `templates/batch.yaml`
document 0 and `templates/maintenance.yaml` document 1. Only `orders/sweep`
introduces a conflict. The 1,200-second deadline for `archive/sweep` already
exceeded its 900-second interval. A separate PR makes the same moves with
both windows unchanged.

Three workload comparisons remain **unknown**. The deadline PR also drops
the deadline for `orders/rotate`. A monthly schedule lacks a trusted fixed
interval. In another PR the prior deadline is absent, so a current overlap
cannot establish when it began. The replay checks their diagnostics and
requires no findings for those identities. They contribute to neither
metric and provide no evidence of safety.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/cronjob-window-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Within each PR the test matches findings one to one by namespace and name,
including code, reason, both policies, deadlines and intervals, head template
path and document index, and `static_tool` evidence. A duplicate counts as an
extra. A wrong identity, timing value or source counts as an extra and a miss.
Reversing template, document and interval order preserves the result.

The local replay matched **3 true positives**, with **0 false positives**
and **0 false negatives**. Precision was **3/3 = 1.00** and recall was
**3/3 = 1.00**. These results cover only the synthetic comparator inputs.
The replay uses supplied intervals without parsing cron expressions, running
Helm, simulating scheduling or contacting a cluster. It leaves the external
evaluation corpus, agent quality floor and release gates unchanged.
