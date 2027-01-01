# Restore destination access to an incremental backup chain

`reviewRestoreChainDestinationFit` compares two metadata inventories for one
`selectedChainId` and one `restoreDestinationId`. It checks every backup needed
by each retained restore target, including the target itself.

Suppose the targets are `daily → delta → full` and `weekly → full`. The standby
can reach `local` but cannot reach `remote` or `vault`. Each incremental backup
stays in `local`. Moving the last accessible copy of `full` affects both targets
even though every backup still has a replica.

| Repositories holding `full` at base | Repositories holding `full` at head | Result for both targets                                    |
| ----------------------------------- | ----------------------------------- | ---------------------------------------------------------- |
| `local`, `remote`                   | `remote`, `vault`                   | `placement-gap` with `newlyInaccessibleBackupId` of `full` |
| `local`, `remote`                   | `remote`, reachable `mirror`        | `fits`                                                     |
| `local`, `remote`                   | `remote`, unlisted `mirror`         | `unknown` due to `unknown-reachability`                    |

## Comparison rules

- The caller supplies `base` and `head`. Each has an `inventoryComplete` flag,
  `restoreTargets`, `backups` and `reachability`. A target is a
  `(chainId, backupId)` pair listed in both target rosters for the selected chain.
  Added and removed targets are outside the comparison.
- Each backup declares its `chainId`, `backupId`, `parentBackupId` and
  `replicaRepositoryIds`. Each revision follows its own parent links within that
  chain until an explicit `null` parent. A missing target row, missing parent
  row or repeated ID makes the path `unknown` with reason `missing-target`,
  `missing-parent` or `cycle` and the affected `backupId`. These checks precede
  placement assessment. An otherwise valid path in an incomplete inventory
  yields `unknown` with reason `incomplete-inventory`.
- Access uses the exact `(destinationId, repositoryId)` pair. Its `status` is
  `reachable`, `unreachable` or `unknown`. An omitted pair is unknown. A single
  reachable replica suffices for that member. Different members can use different
  repositories.
- Starting at the target, the first member without a reachable copy determines
  the result. If any of its copies has uncertain access, the reason is
  `unknown-reachability`. If all copies are explicitly unreachable or the
  placement list is empty, the result is `placement-gap` with the
  `firstInaccessibleBackupId`. A fully accessible path yields `fits`.
- Each target preserves both paths and their replica evidence.
  `newlyInaccessibleBackupId` names the first head gap only for a transition
  from `fits` to `placement-gap`. It is `null` for persistent gaps, repairs,
  uncertainty and unchanged coverage.

## Bounds and evidence

Each revision accepts up to 1,000 targets, backups, reachability rows and
replica IDs per backup, with 10,000 raw replica references in total. Iterative
walks across all retained targets in one revision allow 10,000 member lookups
and 10,000 reported replica references, counting shared paths each time.
Targets and distinct replica IDs sort in ASCII order. Members stay in parent
order.

IDs follow the [backup destination coverage](../architecture/backup-destination-coverage.md)
convention of 1–128 ASCII characters matching `[A-Za-z0-9][A-Za-z0-9_.:-]*`.
Duplicate target, backup or reachability keys, sparse arrays, malformed rows
and exceeded limits raise `invalid normalized input`. The checker leaves the
input unchanged and omits extra properties from the report.

This internal RecoveryGuard helper reports `model_inferred` observations only.
The caller is responsible for inventory provenance, completeness and revision
binding. No restore drill, backup command or connectivity probe runs. Declared
access cannot demonstrate data integrity or recoverability. Public exports,
sandbox integration, the manifest and the UI are unchanged.

Run the synthetic cases from the repository root with Node 24.

```sh
pnpm --filter @ctr/evidence exec vitest run test/restore-chain-destination-fit.test.ts --maxWorkers=1
```
