# Planner mutation dispatch spacing

`driveProjectPartialWriteReceipt` applies `minimumWriteIntervalMs` to the
actual times its write port is called. It also honors `notBeforeMs`, the caller's
backoff deadline. Before each new mutation, it waits for the later applicable
deadline, persists the `begin_write` intent, and checks the deadline again after
persistence. Slow evidence persistence can therefore move the dispatch later,
and no-op reads and readback reconciliation do not count as mutation calls.

The driver tracks dispatch times only for the lifetime of one invocation. The
current `begin_write` evidence records its timestamp before durable persistence
and has no separate dispatch timestamp. After a restart, that evidence cannot
prove when the previous write port call occurred, so the driver cannot guarantee
minimum interval spacing across process restarts. Callers that need a restart
backoff must supply a suitable `notBeforeMs`. This behavior does not configure a
live GitHub rate limit or serialize concurrent callers; those remain caller
responsibilities. Pending evidence is still reconciled by readback before a new
mutation, and each intent and readback remains durably persisted in order.

Focused offline coverage:

```sh
pnpm --filter @ctr/planner exec vitest run test/planner-dispatch-spacing.test.ts --maxWorkers=1
```
