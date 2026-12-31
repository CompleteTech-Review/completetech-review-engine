# Velero schedule status corpus v1

This fictional fixture corpus exercises `reviewBackupSchedules` against
independently authored target-level labels. Each target label includes its status,
sorted uncertainty reasons, and the exact namespace-qualified schedule references
reported as active, paused, unknown, or conflicting witnesses. Schedule identity is
`namespace/name`, so equal names in separate namespaces remain separate witnesses.

The seven cases cover two active schedules for one target, equal names across
namespaces, a paused schedule with an active alternative, actionable paused-only and
absent gaps, unknown membership, a conflicting identity, and truncated inventory.
The reduced-schedule control removes one of two active schedules and verifies that
the remaining schedule still covers the target. Active declarations are configuration
observations only; they do not establish a completed backup, successful restore, or
achieved recovery objective.

## Scoring

The Vitest suite at
`packages/evidence/test/velero-schedule-status-corpus.test.ts` matches labels one to
one using case, observation kind, resource, diagnostic, uncertainty reasons, and
schedule witnesses. The deliberately changed label scores one false positive and
one false negative, and a duplicated actual label cannot match twice.

On this fixture set, all 11 labeled observations score 11 TP, 0 FP, and 0 FN:
precision is `11/11 = 1` and recall is `11/11 = 1`. The two actionable coverage gaps
(one paused-only and one absent) score 2 TP, 0 FP, and 0 FN: precision and recall are
each `2/2 = 1`. The four unknown target assessments score 4 TP, 0 FP, and 0 FN:
precision and recall are each `4/4 = 1`. Unknown cases remain separate from actionable
gaps because inventory or membership uncertainty does not prove missing coverage.

These are deterministic fixture measurements of the checker, not model evaluation
or production performance. Live inventory quality, actual backup completion, restore
outcomes, and achieved recovery objectives are unavailable to this offline suite.
No per-agent quality floor or CI regression policy is set or changed here.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/velero-schedule-status-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```
