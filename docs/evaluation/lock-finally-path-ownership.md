# Lock finally path ownership corpus v1

The offline `analyzeLockFinallyPathOwnership` model follows caller-normalized control flow for one actor and one identified lock. Explicit success, failure, exception, return, and normal edges preserve path distinctions. A failed acquisition leaves the lock unowned; cleanup is reported only when a preceding attempt for that lock is reachable. Findings include source locations and the shortest deterministic edge witness. Visited states are bounded, and incomplete control flow is marked as incomplete. Lock identities on operations prevent an unrelated lock from changing the analyzed ownership state. Reentrant lock semantics are unsupported and rejected.

Replay from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/lock-finally-path-ownership.test.ts --maxWorkers=1
```

The replay fixture contains independent failed-acquisition and ownership-join defect labels, guarded and retry-success clean cases, and an incomplete case held separately as unknown. Defect scoring matches exact release location and witness one to one. The local replay result is 2 true positives, 0 false positives, 0 misses, precision 1, recall 1, and 1 unknown case.

This is model-inferred analysis of supplied graph data. It does not execute or instrument source, establish that a race occurred, or infer unprovided control flow. The corpus is a small deterministic regression sample, not a representative quality estimate or release floor. External evaluations, release floors, runtime exports, and production integration remain open.
