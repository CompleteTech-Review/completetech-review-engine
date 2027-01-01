# Velero backup hook failure policy comparison

`reviewVeleroHookFailurePolicy` compares caller-normalized base and head inventories.
It reports a retained pre-backup hook only when an explicit `fail` policy becomes
explicit `continue`, and emits one exact source witness for every still-selected
namespace, resource, and container binding. Hook order does not affect the result;
post hooks are outside this comparison. Vanished hooks, changed bindings, incomplete
inventories, partial selectors, unknown defaults, and duplicate identities remain
separate outcomes. All output uses RecoveryGuard's `model_inferred` convention.

Replay from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/velero-hook-failure-policy.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The local corpus has two scored cases: one independently labeled defect with two
container witnesses, and one clean case. Replay produced 2 true positives, 0 false
positives, and 0 false negatives; exact-witness precision is 2/2 and recall is 2/2.
One partial-selector case is unknown and excluded from both denominators. These
figures describe only this small synthetic corpus. The comparator does not establish
that a hook failed, that a backup is consistent, or that a restore succeeds. Inventory
provenance, selector normalization, runtime exports, external evaluations, and release
floors remain open; no live Velero or external evaluation was run.
