# ArchGuard entrypoint-loss corpus v1

`fixtures/evaluation/entrypoint-loss-corpus-v1/corpus.json` is a synthetic,
offline corpus for `compareImportEntrypointReachability`. It covers caller-supplied
static import inventories for five scorable cases:

- `cyclic-component-disconnected`: removing one edge from the entry disconnects
  a retained two-module cycle and a leaf reachable only through that cycle.
- `second-entry-preserves-access`: one entry removes its import while a second
  entry keeps the shared module and its helper statically reachable.
- `intermediate-module-deleted`: deleting an intermediate bridge disconnects a
  retained downstream module and reports the edge into the deleted bridge.
- `clean-reordering`: module records, import edge lists, and entrypoints are
  reordered with identical static edges.
- `pre-existing-disconnected-modules`: modules and a cycle that were already
  disconnected before the edit remain excluded from unreachable deltas.

The Vitest suite requires the exact stable case IDs and matches independently
authored labels one to one by case ID, retained module, `previousWitness`, and
`firstRemovedEdge`. Across the five scorable cases it records 4 true positives,
0 false positives, and 0 false negatives (precision 1.00, recall 1.00). The
suite also shuffles records, import edge lists, and entrypoints to verify
deterministic labels without mutating inputs, and alters one expected label in
`cyclic-component-disconnected` to assert that it produces 1 miss and 1 extra
observation (precision 2/3, recall 2/3).

A separate `invalidCases` entry (`unresolved-head-import`) verifies that an
unresolved import target fails with `invalid normalized input` outside the
precision and recall denominators.

## Local command

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/entrypoint-loss-corpus.test.ts --maxWorkers=1
```

## Scope and limitations

These results measure only this small synthetic fixture and the offline static
comparison helper. They make no claim about runtime reachability, dead code,
dynamic imports, import extraction completeness, provenance, live ArchGuard
execution, or production performance. No external datasets, production code,
release thresholds, or CI policies are changed.
