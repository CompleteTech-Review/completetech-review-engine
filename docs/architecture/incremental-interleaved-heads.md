# Interleaved incremental review heads

The [replay test](../../packages/review/test/incremental-interleaved-heads.test.ts)
runs two instances of the [incremental smoke runner](incremental-workflow-smoke.md)
with the same [pinned example](../examples/workflow-incremental-v1.json), agent
scopes and finding IDs. Each instance plans work for a different synthetic head.

| Head | Rename                     | Specialist calls in order    |
| ---- | -------------------------- | ---------------------------- |
| A    | `legacy.ts` to `shared.ts` | `common`, `legacy`, `rename` |
| B    | `shared.ts` to `modern.ts` | `common`, `modern`, `rename` |

All three paths are under `src/`. The `common` specialist matches the new path
on A and the old path on B. The `rename` specialist matches both sides and runs
once per head. Neither run calls `unrelated`. Both plans queue `existing`,
`moved` and `outside` in that order and omit `closed-sibling`.

Each run has separate promises for entry and release at two calls. Once both
runs reach `common`, the test releases A and waits for its `moved` verification
before releasing B. With both verifiers waiting, it releases B, awaits B's
result, then releases A. The test checks the requests and their head SHAs at
each barrier without relying on elapsed time.

- When B receives A's SHA for `moved`, B stops before calling `outside` and
  discards the earlier `existing` answer. Its [graph](workflow-graph-replay.md)
  records the failed verifier as terminal and prevents `finish`. A still
  completes with its own answers.
- With both responses bound to their requested heads, the test compares each
  complete result, including its trace and ordered verification list, with a
  separate run of that head in isolation.

## Replay

From the repository root with Node 24 and pnpm 10, run

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter '@ctr/review...' --workspace-concurrency=1 run build
pnpm --filter @ctr/review exec vitest run --maxWorkers=1 test/incremental-interleaved-heads.test.ts
```

## Evidence limits

This offline replay uses synthetic comparisons and injected callbacks. It
does not establish real corpus coverage, authenticated Git history, authoritative
selection of changes or findings, durable execution, or publication safety.
Graph completion grants no review approval. Preset registration and live
integration remain open. The workflow owner still needs to decide which prior
findings and context can be reused and when to require a full review under #452.
