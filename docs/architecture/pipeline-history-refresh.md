# PipelineGuard bracketed Actions history refresh

`readRefreshedPipelineRunHistory` is an internal offline reader that brackets
`readPipelineRunHistoryPages` with injected observations of the current
repository, pull request number, and head SHA.

## Why bracketing is needed

`readPipelineRunHistoryPages` validates scope on every page it receives, but it
cannot detect when the pull request advances (or when repository or pull request
identity changes with an identical head SHA) while pages are being collected.

## Behavior and boundaries

- Before awaiting anything, the reader snapshots and freezes the requested
  `target` (`repositoryId`, `pullNumber`, `headSha`), the expected
  `workflowIds` roster, and local references to `readCurrentTarget` and
  `readPage`.
- Invalid requests fail immediately with `PipelineRunHistoryError` before any
  injected callback is invoked.
- On the initial observation, a target mismatch skips page collection entirely
  and returns `{ outcome: 'withheld', reason: 'initial_mismatch', projection: null }`.
  A thrown or malformed initial observation likewise skips collection with
  `reason: 'initial_read_failed'`.
- On a matching initial observation, pages are collected through
  `readPipelineRunHistoryPages`, which still snapshots reused reader buffers
  before requesting subsequent pages.
- After collection, the reader performs a final `readCurrentTarget()` call. If
  that call throws, returns malformed data, or observes a different
  `repositoryId`, `pullNumber`, or `headSha`, all attempt details are withheld
  (`outcome: 'withheld'`, `projection: null`).
- When both bracketing observations match the snapshotted target, the reader
  returns `{ outcome: 'stable', target, observedTarget, projection }`,
  preserving `missing`, `pending`, `incomplete`/`truncated`, and `completed`
  outcomes from `readPipelineRunHistoryPages`.
- Scope and duplicate errors thrown by `readPipelineRunHistoryPages` propagate
  without returning a projection.

## Remaining race after the last read

Bracketing only detects drift that occurs before the final
`readCurrentTarget()` observation resolves. A check-then-act window still
remains after the last read: the repository, pull request, or head SHA can
advance between that final observation and any downstream use of the returned
projection. Downstream consumers that persist or publish evidence must still
bind and re-check the target identity at their own boundary.

## Explicit non-goals

This module is internal and is not exported from the package entry point. It
performs no network or Actions requests, does not execute scanners or workflows,
does not publish results, and does not promote recorded run status into
reproduced evidence.
