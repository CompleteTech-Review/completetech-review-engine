# Observed second-stage durable replay

`apps/worker/test/observed-second-stage-durable-replay.integration.test.ts` combines
the owned review execution PostgreSQL fixture and registered observed mock manifest
with the real mock stage sequence, executor, and execution store. Controlled
deterministic stage responses make the first stage complete with a dry-run
publication marker and the observed stage fail. The test verifies the committed
run is `failed` with an `incomplete` decision, stores null result and publication
with no observations, and creates no findings. The first-stage marker does not
appear in persisted evidence.

The test then creates a new executor and submits the same prepared run. PostgreSQL
returns the same evidence digest with `replayed: true`; neither controlled stage
runs again. An injected recording sink observes the existing bounded outcomes:
`failed` for initial execution and `replayed` for the new executor's receipt.
No metric vocabulary or persistence behavior is changed.

This test runs only when `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` enables
the existing owned PostgreSQL fixture. It proves local transaction and replay
behavior with synthetic stage results. It does not start Temporal, enable a
collector, or establish process-loss behavior, telemetry export, or production
database behavior.
