# Lock condition guard identity evidence

`compareLockConditionGuardIdentity` compares synthetic, caller-normalized control-flow graphs from two revisions to check explicit condition wait operations for a mismatch between the lock associated with a condition and the lock definitely held at the wait site.

The caller supplies an entry node, lock-acquire and lock-release nodes (with optional `aliasKnown: false` when a lock alias cannot be resolved), condition-wait nodes (with stable `operation`, `conditionId`, `guardLockId`, and optional `guardAliasKnown: false`), and directed edges. For each matched wait operation, the analyzer propagates a bounded three-state guard fact (`held`, `not-held`, `unknown`) from `entryId` with deterministic lexical tie breaking:

- A known acquire of the condition's guard transitions to `held`.
- A known release of the condition's guard transitions to `not-held`.
- A known acquire or release of an unrelated lock leaves the guard state unchanged.
- An unknown lock acquire transitions `not-held` to `unknown` (preserving `held`).
- An unknown lock release transitions `held` to `unknown` (preserving `not-held`).

A `condition-wait-guard-mismatch` diagnostic is reported only when an after-revision wait can be reached with `not-held` along a feasible supplied branch witness and no matching mismatch existed on that wait before. The report includes the shortest lexically stable witness path, the sorted `heldLockIds` definitely held along that path, `validatorVersion`, and `evidenceLevel: 'model_inferred'`.

Incomplete graphs (`complete: false`) and unknown lock aliases affecting a wait return `status: 'inconclusive'` rather than inventing certainty. Input bounds follow `lock-condition-predicate-recheck.ts` (2,000 nodes, 20,000 edges, 256-character IDs without control characters). Duplicate or malformed nodes, missing entry nodes, and dangling edges are rejected.

## Unsupported cases

This is normalized model evidence only (`model_inferred`). It does not:

- Parse source code or extract control-flow graphs from repositories.
- Infer runtime scheduling, thread interleavings, spurious wakeups, or execute customer code.
- Perform alias resolution, pointer tracking, or heap/object-graph modeling beyond the caller's `aliasKnown` / `guardAliasKnown` flags.
- Model interprocedural calls, RAII destructors, callbacks, or exception unwinding unless explicitly represented as nodes and edges.
- Track reentrant lock depth counts or reader/writer lock upgrade and downgrade semantics.
- Evaluate branch conditions or data-dependent path feasibility (all supplied edges are treated as feasible).
- Add package exports, runtime wiring, or CI tool execution.
