# Serial human gate resume

`packages/core/test/serial-human-gate-resume.test.ts` exercises two successive
human gates in one pinned workflow document through the pure
`replayHumanWorkflowGate` and `replayWorkflowGraph` APIs in `@ctr/core`. It
leaves production behavior unchanged.

## Graph and fixtures

The test builds a deterministic pinned workflow with four nodes:

- `start` (`trigger`, `pull_request`), already recorded as `succeeded`.
- `gate-first` (`human`, depends on `start`, `requiredRole: 'repo_admin'`,
  `timeoutMs: 100`).
- `gate-second` (`human`, depends on `gate-first`,
  `requiredRole: 'org_owner_admin'`, `timeoutMs: 250`).
- `finish` (`finish`, depends on `gate-second`).

Checkpointing is modeled with `JSON.parse(JSON.stringify(...))` round-trips so
restored ledgers and gate states are detached snapshots.

## What the test proves

1. **Sequential gating and release.** Before `gate-first` completes,
   `replayWorkflowGraph` reports `gate-first` ready and both `gate-second` and
   `finish` waiting; starting `gate-second` throws `Human node is not ready`
   without mutating the ledger. An authorized `gate-first` approval before its
   deadline records `succeeded` once and releases `gate-second` while `finish`
   remains waiting.
2. **Pinned role and timeout enforcement on restore.** Restoring a checkpointed
   `gate-first` or `gate-second` state against a document with a changed
   `requiredRole` or `timeoutMs` throws
   `Restored human gate does not match run and pinned node` without mutating
   the caller's snapshots.
3. **Uninterrupted vs serialized parity (before deadline).** Replaying a
   duplicate `gate-first` signal against the restored terminal `gate-first`
   state is idempotent. Against a pending `gate-second`, replaying the duplicate
   `gate-first` signal, a signal with `gate-second`'s role naming `gate-first`,
   a revoked `org_owner_admin` signal, and a wrong-role `repo_admin` signal
   each leave `gate-second` pending with no ledger record added. An authorized
   `gate-second` signal at `deadline - 1` (`1449`) yields identical terminal
   state (`completed`), ledger record multiplicity (`1` each for `start`,
   `gate-first`, and `gate-second`; `0` for `finish`), and downstream readiness
   (`finish` ready) on both the uninterrupted and serialized paths.
4. **Uninterrupted vs serialized parity (exact deadline).** Under the same
   sequence of rejected signals, an authorized `gate-second` signal at the exact
   deadline (`1450`) times out as `incomplete`, records `failed` once for
   `gate-second`, and marks `finish` `prevented` on both paths. Late duplicate
   observations remain idempotent.
5. **First-gate timeout propagation.** Timing out `gate-first` at its exact
   deadline (`1100`), even with an authorized signal present, records `failed`
   once and transitively marks both `gate-second` and `finish` `prevented`.
   Attempting to start `gate-second` against the checkpointed ledger throws
   `Human node is not ready` without mutating the ledger.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/core exec vitest run test/serial-human-gate-resume.test.ts --maxWorkers=1
```

## Limits and open work

- All checks run purely offline with deterministic integer timestamps and
  JSON-cloned snapshots. No timers, live permission lookups, persistent storage,
  or Temporal workflows are exercised.
- `roleCheck` values are caller-supplied fixtures. Authoritative role
  verification, revoked-role handling before signal commit, authenticated signal
  intake, durable wake-up delivery, and atomic signal/timeout arbitration remain
  open runtime and ADR work (for example #793 and the owner decision noted on
  #456).
