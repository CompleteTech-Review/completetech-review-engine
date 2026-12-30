# Provider outage replay test

[`provider-outage-replay.test.ts`](../../apps/worker/test/provider-outage-replay.test.ts)
exercises the existing `decideStageRetry` policy with persisted synthetic checkpoints,
an explicitly advanced fake clock, and a fixed workflow key, version and stage ID.
Each model dispatch uses a new in-memory dispatcher to represent worker restart. A
synthetic executor first fails transiently and then succeeds; other cases repeatedly
receive rate limits through the deadline, reach the configured attempt limit, or
report an uncertain side effect. Local review and debit stand-ins use deterministic
core idempotency keys derived from the same tenant, run and source identity.

The test verifies retry scheduling and terminal outcomes, that the uncertain attempt
is not invoked again, and that failed or unresolved execution does not count as a
successful review. These are offline unit tests of retry decisions, dispatcher
behavior and test-owned stand-ins. They do not simulate real provider outages, prove
durable checkpoint persistence or cross-worker coordination, call payment systems,
exercise production retry changes, or establish infrastructure recovery. Live
provider behavior and any durable production wiring remain unverified.
