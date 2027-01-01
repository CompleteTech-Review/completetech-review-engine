# Synchronize dual-driver release evidence

`apps/worker/test/synchronize-dual-driver-release.test.ts` exercises two
independent `SynchronizeTimerDriver` instances wired to separate
`SynchronizeRecoveryCoordinator` objects and separate fake schedulers over a
shared synthetic transactional store. No new retry policy or database dependency
is introduced.

## Scenarios covered

1. **Duplicate due timer and independent PRs:** Both drivers recover the same
   pending observations for two pull requests configured with nondefault quiet
   periods (30 seconds and 12 seconds). While a transaction barrier holds PR 1's
   release on driver A, PR 2 releases normally without waiting on PR 1. When both
   drivers deliver PR 1's due timer, the store serializes the transactions so
   only one intent is created for PR 1's latest head.
2. **Older callback commits before newer push:** Driver A holds the release
   transaction for order 1 right before commit while driver B submits order 2
   with a 30-second quiet period. Order 1 commits first and marks its state
   released; order 2 then commits as the next unreleased observation and creates
   its own intent only after its deadline.
3. **Newer push commits before older callback:** Driver B holds order 2's
   observe transaction right before commit while driver A delivers order 1's due
   callback. Order 2 commits first; order 1's callback then observes the newer
   order watermark and creates no intent. Only order 2's intent is created when
   its deadline arrives.
4. **Lost acknowledgement and dual restart:** PR 1's release transaction commits
   both the released state and its run intent, then fails while returning the
   acknowledgement. After both drivers stop and fresh drivers restart, neither
   driver reschedules PR 1. Retrying the pre-restart timer on both restarted
   coordinators reads the released state and creates no duplicate intent.

## Store atomicity assumptions

The synthetic store enforces the contract required by
`SynchronizeRecoveryStore`:

- Transactions are serialized per scope (`tenant`, `repository`, `pullRequest`).
  Independent pull requests do not block one another.
- Reading state, updating `SynchronizeState`, and inserting a
  `SynchronizeRunIntent` commit atomically. If a transaction fails before
  commit, neither state nor intent changes become visible.
- Intent keys (`tenant`, `repository`, `pullRequest`, `order`, `head`) are
  unique; attempting to insert a duplicate key fails the transaction.
- When a commit succeeds but its acknowledgement is lost, the committed state
  and intent remain durable for subsequent reads and recoveries.

## Intent creation vs. queue delivery

`SynchronizeTimerDriver` and `SynchronizeRecoveryCoordinator` only create
transactional run intents. They do not enqueue jobs, start Temporal workflows,
dispatch model calls, or call GitHub APIs. Downstream queue delivery,
at-least-once consumer handling, durable storage, and production timer
scheduling remain outside this offline evidence note.
