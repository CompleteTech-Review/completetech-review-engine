# Planner pacing deadline safety

`driveProjectPartialWriteReceipt` validates each computed write deadline before
calling `clock.waitUntil`.

## Problem

Both the latest verified write start (`startedAtMs`) and
`minimumWriteIntervalMs` can individually be non-negative safe integers while
their sum exceeds `Number.MAX_SAFE_INTEGER`. Previously, the sum was passed
directly through `Math.max(notBefore, previousStart + interval)` to
`clock.waitUntil`, which let an unrepresentable timing value reach the wait port
before failing on the post-wait `Number.isSafeInteger(atMs)` check.

## Behavior

Before each fresh write (`!isPending && entry.action !== 'no_op'`), the driver:

1. Finds the latest verified entry with a non-null `startedAtMs`, skipping
   intervening `no_op` entries.
2. Rejects any `previousStart` that is not a non-negative safe integer or where
   `interval > Number.MAX_SAFE_INTEGER - previousStart`, throwing
   `invalid pacing deadline`.
3. Computes `spacingDeadline` and selects
   `deadline = Math.max(notBefore, spacingDeadline)`, verifying that `deadline`
   is a non-negative safe integer before calling `clock.waitUntil(deadline)`.
4. Continues to reject early clock returns (`!Number.isSafeInteger(atMs) || atMs < deadline`)
   before persisting `begin_write` or calling `write`.

When a computed deadline is invalid, the driver does not call `waitUntil`,
persist `begin_write`, or invoke `write` for the affected entry, and does not
replay already verified work. When restarting from a pending `begin_write` or
after intervening `no_op` entries, their successful readbacks are persisted
before advancing to the next fresh write where deadline validation runs.

## Scope

The public interface of `driveProjectPartialWriteReceipt` is unchanged. This
remains an offline orchestration helper and does not select live rate limits.

Focused synthetic coverage:

```sh
pnpm --filter @ctr/planner exec vitest run test/planner-pacing-deadline-safety.test.ts --maxWorkers=1
```
