# Remediation repeated acknowledgement loss

`apps/worker/test/remediation-repeated-ack-loss.test.ts` exercises repeated
ambiguous appends inside a single bounded `re_review` node executed by
`executeRemediationCycles`. It complements the single-failure restart suite in
`apps/worker/test/remediation-commit-recovery.test.ts` by keeping two additional
executors queued on the same shared lock before each failure occurs, then
releasing them one at a time after each error.

## Replay command

```bash
pnpm --filter @ctr/worker exec vitest run test/remediation-repeated-ack-loss.test.ts --maxWorkers=1
```

## Scenarios covered

- **Unresolved exhaustion:** `append` commits cycle 1 then loses the
  acknowledgement, and later commits cycle 2 then loses the acknowledgement,
  while two queued executors wait on the same lock. Each released executor reads
  the committed prefix before verifying, verifies only the next cycle, and the
  final history, result and verifier sequence (`[1, 2, 3]`) match an
  uninterrupted run.
- **Early resolution:** cycle 1 is unresolved with ack loss and cycle 2 is
  `resolved` with ack loss. The third executor reads `[1, 2]`, observes the
  committed resolution, returns `{ outcome: 'resolved', cycles: 2 }` without
  calling `verify`, and matches the uninterrupted run (`[1, 2]`).
- **Lower verification cap:** with `maxIterations: 3` and `verificationCap: 2`,
  ack loss occurs at cycles 1 and 2. The third executor reads `[1, 2]`, stops at
  the effective cap without calling `verify`, and returns
  `{ outcome: 'incomplete', cycles: 2 }`.
- **Pre-commit control:** cycle 1 fails before commit and cycle 2 commits then
  loses the acknowledgement. Cycle 1 is retried because nothing was committed
  (`verify` sequence `[1, 1, 2, 3]`), while cycle 2 is not repeated. The final
  history and result match the uninterrupted run.

All cases use deterministic deferred barriers (no timers or sleeps), real
`WorkflowNodeSchema` validation via `executeRemediationCycles`, exact evidence
reference assertions, ordered cycle number checks, and bounds checks confirming
no verification occurs beyond the effective cap and no committed cycle is
verified twice.

## Evidence limits

- The shared `CycleStore` is an in-process test fixture with a manual FIFO lock
  gate. It does not exercise Temporal workflows, network calls, Postgres, S3, or
  any production lock implementation.
- No production code or production lock behavior is changed.
- Cross-process/cross-host lock contention, crash durability, filesystem fsync
  behavior, and idempotent side-effect reconciliation inside a real verifier
  remain unproven and belong to durable integration work (#793).
- Full monorepo verification (`pnpm verify`) should run in GitHub CI; local
  checks in constrained environments run only the focused suite and targeted
  lint/typecheck/format checks.
