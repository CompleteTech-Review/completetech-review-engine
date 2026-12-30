# Stored publication replay evidence

The owned queue and Temporal roundtrip verifies that a synthetic opened pull
request reaches the worker and stores an immutable dry-run publication receipt.
The test compares tenant, repository, pull request, run and head identity with
the admission fixture. It checks the Temporal workflow input head, publication
head, review `commit_id`, aggregate check `head_sha`, `COMMENT` event, `dryRun`
and an empty `writes` list. Replaying the same queue reference must preserve the
receipt digest and all of those fields.

## Run locally

With Node 24, pnpm dependencies, disposable PostgreSQL binaries, a running local
SQS service and the verified standalone Temporal CLI available, run:

```bash
CTR_QUEUE_JOIN_TESTS=1 \
CTR_QUEUE_JOIN_SQS_ENDPOINT=http://127.0.0.1:4566 \
CTR_TEST_PG_BINDIR=/usr/lib/postgresql/16/bin \
CTR_TEMPORAL_CLI=/path/to/temporal \
pnpm --filter @ctr/worker exec vitest run test/queue-temporal.integration.test.ts --maxWorkers=1
```

The test owns its disposable PostgreSQL fixture, queue, Temporal namespace and
worker processes. `stored-publication.test.mjs` tests the assertion helper
without those services:

```bash
pnpm --filter @ctr/worker exec vitest run test/stored-publication.test.mjs --maxWorkers=1
```

## Evidence boundary

This is local synthetic evidence for stored dry-run output and idempotent replay.
It does not call GitHub or prove that a review or aggregate check was published
to a live sandbox repository. The live sandbox M0 gate and its owner-posted
receipt remain separate evidence and still require their configured GitHub
access and gate decisions.
