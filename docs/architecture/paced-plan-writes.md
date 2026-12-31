# Offline paced plan writes

`driveProjectPartialWriteReceipt` drives an already approved, ordered diff using
injected evidence persistence, write, clock and readback ports. It starts from evidence validated by
`projectPartialWriteReceipt`, preserves that evidence, and returns both the
updated evidence and its partial receipt projection. It does not authorize the
plan or mutate Project state itself.

For each create or update, the driver awaits `persistEvidence` with a
`begin_write` record before calling the write port. The caller must make that
operation durable before it resolves. A restart can then load the pending record
even if the process stopped during the write. The driver then reads the object back and accepts it only when the stable
key, expected digest and (for updates) existing ID match. A rejected or timed
out write is treated as ambiguous: a matching readback resolves it, while a
missing, failed or mismatched readback stops the run with the entry pending.
On restart, the driver reads a persisted pending entry before it can dispatch any new
write, so a remotely accepted create is not issued twice. No-ops are also read
back and must match before they count as verified. Every recorded `read_back`,
including an uncertain observation, is passed to `persistEvidence` and must be
durable before it resolves. The driver awaits this before progressing to the
next entry, so a restart can reconstruct the verified prefix in order. If
persistence fails, the driver stops and propagates the error; callers must reload
the durable evidence before retrying.

The caller supplies the minimum interval between writes and a `notBeforeMs`
deadline for backoff. An optional `writeDeadlineMs` source supplies another
absolute deadline for each fresh mutation. The driver waits until the latest
deadline, then rechecks the source before persisting `begin_write`; a deadline
that moves during sleep causes another wait. At most eight extensions are
accepted for one write. The source must return a non-negative safe integer; a
null result or thrown error is unavailable, and the driver fails before
persisting or dispatching that write. Deadline arithmetic and clock readings
must also remain safe integers. Reconciliations and no-op reads do not consult
the source, dispatch writes or consume the pacing interval. The driver stops at
the first uncertain readback;
its returned projection therefore reports verified, pending and remaining
entries without claiming completion. The existing receipt formatter can report
success only after all diff entries have verified and its approved per-kind
counts match those entries.

Focused synthetic coverage uses fake clocks and offline ports:

```sh
pnpm --filter @ctr/planner exec vitest run test/paced-plan-writes.test.ts --maxWorkers=1
```

The eight extension limit bounds retries when a caller deadline keeps moving.
This is an offline orchestration helper. Its tests establish local deadline
rechecks and evidence ordering only; they do not establish live GitHub secondary
rate-limit behavior. Durable evidence storage, serialization between concurrent
callers, live pacing policy, authorization, and GitHub transport remain the
caller's responsibility.
