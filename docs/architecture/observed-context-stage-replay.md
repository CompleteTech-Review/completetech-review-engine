# Observed context and two-stage replay evidence

This note records local seam coverage for combining shared PR context loading
with the observed two-stage mock execution path inside `createMockReviewExecutor`.
Existing executor tests exercised context loading and observed stage execution
separately.

`apps/worker/test/observed-context-stage-replay.test.ts` composes the real
`consumeSharedPrContext` consumer with an in-memory immutable artifact
repository, a pinned v1 linked-requirements fixture and a synthetic admitted
reader, then drives a controlled execution store through the real
`executeMockStageSequence` with instrumented `executeMockStage` and
`executeObservedMockStage` doubles.

Verified behaviors:

- **Combined execution:** Both stages receive the exact same admitted head
  files, the committed observation set matches the final stage's findings and
  review identity, and only the final stage's publication reaches the store
  commit.
- **Immutable context and receipt replay:** After mutating the loader fixture
  to return a different requirements source and items, replaying the review
  rechecks capture admission, returns the unchanged committed context bytes
  without invoking the loader again, and returns a replayed receipt with no
  additional stage work.
- **Revoked replay:** When the admitted reader rejects on replay, execution
  fails without consulting the artifact repository, store or stage doubles.
- **Snapshot drift rejection:** When the store snapshot differs in one file from
  the admitted context files, execution rejects with a shared context capture
  mismatch before either stage runs and without committing a receipt.

Scope and limits:

- The unconfigured worker path, encoded v1 context format and database schema
  remain untouched.
- This is an offline unit-seam test using synthetic in-memory doubles rather
  than PostgreSQL, Temporal, S3, GitHub or worker-thread isolation. Real
  database commit/rollback, row-level security and worker-thread execution are
  verified separately in their respective suites.
