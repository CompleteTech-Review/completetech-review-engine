# RecoveryGuard deterministic baseline corpus v1

The synthetic corpus in
`packages/evidence/test/fixtures/evaluation/recovery-guard-baseline-v1/corpus.json`
exercises the merged `reviewBackupSchedules` configuration check on fictional Velero
schedule inputs. Expected labels are hand-authored independently of the
implementation and bound to case ID, resource identity (target ID or
`namespace/name` schedule ID), and diagnostic identity (coverage status with sorted
uncertainty reasons, identity conflict with sorted reasons, or unknown target
membership).

Version 1 covers six required cases:

- `defective-paused-schedule`: `payments-db` covered only by paused
  `velero-prod/daily-payments` while unrelated `velero-ops/daily-metrics` is active.
- `repaired-resumed-schedule`: the same `velero-prod/daily-payments` schedule
  resumed (`paused: false`) for `payments-db`.
- `healthy-control`: `orders-db` and `ledger-db` covered by active schedules with an
  unrelated sandbox schedule present.
- `mixed-resources`: overlapping active and paused schedules, paused-only, absent,
  unknown paused status, conflicting duplicate schedule identity
  (`paused-mismatch` and `targets-mismatch`), and an unrelated dev schedule.
- `incomplete-inventory-and-unknown-membership`: `inventoryComplete: false` with a
  dynamic schedule (`targets: { kind: 'unknown' }`) and an unrelated explicit
  schedule.
- `namespace-identity-isolation`: identical schedule names in distinct namespaces
  (`velero-prod/daily` and `velero-staging/daily`) without conflict.

Use a new corpus version for incompatible changes to case IDs or label schemas.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/recovery-guard-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and measured results

The test matches observations one to one by canonical `(caseId, kind, resourceId,
diagnostic, reasons)` key, consuming each expected label at most once. Precision is
`TP / (TP + FP)` and recall is `TP / (TP + FN)`, reported with explicit denominators
(`precisionDenominator` and `recallDenominator`); a zero denominator yields `null`.

Current baseline results:

- All bound observations: 17 TP, 0 FP, 0 FN, precision `1` (`17/17`), recall `1`
  (`17/17`).
- Non-active findings (paused-only, absent, unknown, identity conflict, unknown
  membership): 11 TP, 0 FP, 0 FN, precision `1` (`11/11`), recall `1` (`11/11`).
- Active controls: 6 TP, 0 FP, 0 FN, precision `1` (`6/6`), recall `1` (`6/6`).

The test also checks that unrelated schedules never emit target assessments or
spurious matches (including when `requiredTargets` is empty), that changing a
label's diagnostic or resource identity produces 1 FP and 1 FN, and that duplicate
actual observations cannot consume one expected label twice. Missing, duplicate, or
unexpected case IDs and mismatched label `caseId` bindings fail the test.

## Scope and limitations

These cases measure offline configuration checks over caller-normalized Velero
schedule inputs only. They provide no restore or disaster recovery drill evidence,
do not verify backup execution success, recoverability, or RPO compliance, and do
not access clusters or inspect secrets.

This corpus does not wire RecoveryGuard into the Tier 0 sandbox, evaluate the
specialist model, modify production code, or set a model quality floor or CI policy.
Authenticated manifest normalization, the companion evaluation repository, owner
decisions on §6/§6A, and per-agent floor and regression-gate thresholds remain open
work for their owners.
