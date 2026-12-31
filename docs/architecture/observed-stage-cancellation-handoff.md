# Observed stage cancellation handoff

The persisted mock executor runs the fixed and observed stages inside one store
callback. Both stages receive the executor's composed `AbortSignal`. The sequence
checks that signal after each stage settles and before returning a successful final
stage, so a completion that races cancellation becomes `cancelled` with an
`incomplete` decision. The executor maps that result to a callback outcome with a
null result and publication, and waits for the store acknowledgement before it
returns to its caller.

The worker replay uses deferred promises rather than elapsed-time sleeps:

```sh
. ~/tools/env
pnpm --filter @ctr/worker exec vitest run test/observed-stage-cancellation-handoff.test.ts --maxWorkers=1 --minWorkers=1
```

`apps/worker/test/observed-stage-cancellation-handoff.test.ts` drives the real
`createMockReviewExecutor` and real stage sequence through the mocked persistence
port. Deferred stage responses cover abort at first-stage settlement, cancellation
while stage two is pending, and abort immediately before the successful second-stage
response is consumed. The test checks invocation counts, propagated signal state,
incomplete decisions, absent publication, a concurrent successful review, and a
store acknowledgement held after callback completion.

This is local deterministic evidence for callback composition and acknowledgement
ordering. It does not exercise PostgreSQL transaction rollback, row locks, durable
receipt replay, Temporal delivery timing, or a live worker. The PostgreSQL store
suite remains responsible for persistence and isolation evidence; those services
are outside this replay.
