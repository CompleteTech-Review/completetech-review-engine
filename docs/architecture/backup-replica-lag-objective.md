# Backup replica lag objective (RecoveryGuard)

`reviewBackupReplicaLagObjective` evaluates caller-normalized snapshot and destination completion timestamps against a caller-specified evaluation instant and maximum snapshot age. It selects the freshest source snapshot whose transfer completed by that instant independently for each required scope and destination. Age is measured from `snapshotAt`, so a recent completion of an old source snapshot cannot hide an RPO breach. Equality with the maximum age is healthy.

## Comparison contract

- Required scope and destination IDs are explicit. Each Cartesian pair receives one `healthy`, `breach`, `pending`, `missing`, or `unknown` result.
- Source snapshots and completions use normalized UTC timestamps. Later snapshots are excluded from the point-in-time view. A transfer whose completion is later than the evaluation instant is pending at that instant.
- Pending transfer IDs remain visible alongside a completed copy assessment. They do not replace the freshest completed snapshot or erase an existing breach. With no completed or pending transfer, complete inventory means `missing`; incomplete inventory means `unknown`.
- Exact duplicate transfer observations are idempotent. Reusing a transfer ID for conflicting observations is rejected. Results use stable scope and destination order.
- Each input list is limited to 1,000 items and the required scope/destination comparison to 10,000 pairs. Invalid normalized input produces a generic error.

## Local replay

Run from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/backup-replica-lag-objective.test.ts --maxWorkers=1
```

The fixture at `fixtures/evaluation/backup-replica-lag-objective-v1/corpus.json` has nine independently labeled cases: clean status rows and two exact stale-copy defect witnesses. Replay yielded precision 1.0 (2/2) and recall 1.0 (2/2); unknown inventory remains outside the breach denominator. The test also substitutes a wrong witness and verifies precision and recall both fall to 0.5.

## Evidence limits

The input timestamps and inventory are caller supplied. Outputs are `model_inferred`; they do not authenticate source or destination clocks, establish snapshot integrity, or verify restoration. No storage, backup service, restore operation, external evaluation, runtime export, or release floor is involved. Authenticated normalization and any external evaluation remain open integration work.
