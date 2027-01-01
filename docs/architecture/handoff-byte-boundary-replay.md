# Handoff byte boundary replay

`apps/worker/test/handoff-byte-boundary-replay.test.ts` replays exact serialized
UTF-8 context limits across the real worker model node dispatcher
(`createModelNodeDispatcher`) and the turn context builder
(`buildWorkflowTurnContext`), following the structure of
[isolated review handoffs](isolated-review-handoffs.md).

## What is verified

- The continued-turn envelope length is calculated independently as
  `Buffer.byteLength('ctr-workflow-turn-context-v1\n' + JSON.stringify(...), 'utf8')`
  for a predecessor transcript containing multibyte UTF-8 characters (CJK, emoji,
  accented letters), escaped double quotes, and newlines.
- The exact budget is strictly larger than both the JavaScript UTF-16 `.length`
  and the unescaped UTF-8 byte count.
- Direct calls to `executeWorkflowModelStep` (which delegates to the internal
  `buildWorkflowTurnContext` builder) succeed at exact fit with identical
  serialized output and reject with `budget_exceeded` when one byte short
  without invoking the executor.
- Deferred synthetic siblings (`fresh` and `sibling`) complete in both
  `fresh-first` and `sibling-first` orders under the same pinned tenant, run, and
  head binding.
- At exact fit, the continued successor dispatches once with the exact expected
  UTF-8 byte length, contains only the declared `fresh` transcript (excluding
  `sibling`), records a succeeded ledger entry, and leaves `unrelated` runnable
  so `finish` becomes ready.
- At one byte short, the continued successor fails with a `failed` ledger entry
  (`handler_failed`), never reaches the synthetic executor, saves no truncated
  output in the dispatcher store, leaves the sibling outputs intact, and keeps
  the unrelated fresh turn runnable while `finish` remains unready.

## Focused offline command

Run only this test file with one worker:

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/handoff-byte-boundary-replay.test.ts
```

## Limits of the evidence

- All executions are offline against in-memory dispatcher state and deferred
  synthetic executors; no live model providers, network calls, Postgres,
  Temporal, or S3 services are invoked.
- The test proves byte-exact serialization and fail-closed budget enforcement
  inside one dispatcher instance. It does not prove cross-process atomicity,
  authorization, durable ledger persistence, or live workflow orchestration.
- The graph contract, schemas, public presets, and production source files are
  unchanged.
