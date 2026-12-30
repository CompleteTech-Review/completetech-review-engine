# Paced write input isolation

`driveProjectPartialWriteReceipt` captures a detached snapshot of its approved
diff inputs before invoking any injected port.

## Snapshot boundary

After validating `minimumWriteIntervalMs` and `notBeforeMs`, the driver clones:

- `binding` (`repository`, `session`, `version`, `digest`)
- `plan`, copying the array and each `DiffEntry` (`key`, `digest`, `action`, and `id` for non-`create` entries)
- `evidence`, copying the array and each event along with its nested `binding` and `read_back` `observation`

The detached snapshot is validated with `projectPartialWriteReceipt` before
binding and invoking any port method (`clock.waitUntil`, `clock.now`,
`persistEvidence`, `write`, `readBack`).

## Callback isolation

Across every asynchronous boundary inside the loop:

- `begin_write` and `read_back` events passed to `persistEvidence` are cloned
  separately from the driver's internal evidence list, and each event receives
  its own cloned `binding`.
- The `DiffEntry` passed to `write` is cloned from the captured `plan` snapshot.
- The `observation` returned by `readBack` is cloned immediately upon return
  inside the existing `try`/`catch` block.
- The `evidence` array returned in `PacedWriteResult` contains cloned events so
  subsequent caller mutations do not share references with internal state.

## Preserved behavior

Validation errors, pacing deadlines, restart reconciliation from pending
evidence, and readback failure handling (`readback_unavailable` and
`readback_mismatch`, including stopping without persisting a `read_back` event
for mismatched or unavailable `no_op` checks) are unchanged. This remains an
offline orchestration helper and does not perform real Project writes or
enforce live rate limits.

Focused synthetic coverage:

```sh
pnpm --filter @ctr/planner exec vitest run test/paced-write-input-isolation.test.ts --maxWorkers=1
```
