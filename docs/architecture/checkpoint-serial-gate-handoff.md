# Checkpoint serial human gate handoff

`packages/core/test/checkpoint-serial-gate-handoff.test.ts` verifies
`replayHumanWorkflowGateWithCheckpoint` across a handoff between two distinct
human gates in one pinned workflow DAG, with an independent fork branch that
must also succeed before the second gate can start. It leaves production
behavior unchanged.

## Graph and fixtures

The test builds a deterministic pinned workflow with five nodes:

- `start` (`trigger`, `pull_request`), already recorded as `succeeded`.
- `gate-one` (`human`, depends on `start`, `requiredRole: 'repo_admin'`,
  `timeoutMs: 100`).
- `independent-check` (`shared_scanner`, depends on `start`,
  `scanner: 'static-scan'`).
- `gate-two` (`human`, depends on `gate-one` and `independent-check`,
  `requiredRole: 'plan_approver'`, `timeoutMs: 150`).
- `finish` (`finish`, depends on `gate-two`).

Checkpoints are serialized and restored across observation boundaries using
`JSON.parse(JSON.stringify(...))` round-trips. All timestamps are synthetic
integer milliseconds.

## What the test proves

1. **Fork prerequisite gating and cross-gate isolation.** Neither `gate-two`
   nor `finish` is ready while `gate-one` or `independent-check` is incomplete.
   Starting `gate-two` before both prerequisites succeed throws
   `Human node is not ready` without mutating the ledger. Reusing a restored
   `gate-one` checkpoint to resume `gate-two` throws
   `Checkpoint does not match run and pinned node` without mutating the
   checkpoint. A failed `independent-check` puts `gate-two` and `finish` in
   `prevented` even after `gate-one` completes.
2. **Uninterrupted vs interrupted parity (completion path).** For both
   `gate-one` and `gate-two`, replaying observation batches with
   serialize/restore round-trips and empty batches matches uninterrupted replay
   at every observation boundary. A late signal for `gate-one` past its deadline
   leaves `gate-one` `completed` with one ledger record and advances only
   `lastObservedAt`. Carrying `gate-one`'s restored terminal ledger and the
   succeeded `independent-check` record through `replayWorkflowGraph` releases
   `gate-two`. A late `gate-one` signal, a denied `plan_approver` signal, and a
   wrong-role `repo_admin` signal each leave `gate-two` pending. An authorized
   `plan_approver` signal at `deadline - 1` (`1349`) completes `gate-two` once,
   and downstream readiness agrees (`finish` in `ready`).
3. **Uninterrupted vs interrupted parity (exact-deadline timeout path).** Under
   empty batches, a late `gate-one` signal, and a denied role on `gate-two`,
   backdated observations across an empty batch are rejected with
   `Observation time precedes previous observation` without mutating the
   checkpoint. An authorized `plan_approver` signal at `gate-two`'s exact
   deadline (`1350`) times out as `incomplete`, records `failed` once, and
   marks `finish` `prevented` identically across interrupted and uninterrupted
   execution.
4. **First-gate timeout propagation.** Timing out `gate-one` at its exact
   deadline (`1100`), even with an authorized signal present, records `failed`
   once and transitively marks `gate-two` and `finish` `prevented` even when
   `independent-check` succeeds. Starting `gate-two` throws
   `Human node is not ready` without mutating the ledger.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/core exec vitest run test/checkpoint-serial-gate-handoff.test.ts --maxWorkers=1
```

## Limits and open work

- All checks run offline with synthetic integer timestamps and JSON-cloned
  checkpoints. No timers, live authorization lookups, persistent checkpoint
  storage, or Temporal workflows are exercised.
- `roleCheck` values are caller-supplied fixtures. Authoritative role checks,
  revoked-role handling before signal commit, authenticated signal intake,
  durable wake-up delivery, and atomic signal/timeout arbitration remain open
  runtime and ADR work (for example #793 and the owner decision noted on #456).
