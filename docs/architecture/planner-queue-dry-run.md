# Synthetic planner queue dispatch

Refs #166. The local reference consumer can optionally dispatch planner references
through the existing comments-only planner processor. It is disabled by default.
Only `CTR_QUEUE_REFERENCE_MODE=local-synthetic` supports this composition. Set
`CTR_QUEUE_SYNTHETIC_PLANNER_ENDPOINT` to an explicitly provisioned synthetic HTTP
service at a numeric loopback address and port (for example `http://127.0.0.1:8080/`).
Use only isolated synthetic database and queue data. This service is a test fixture.
Keep real App credentials, customer data and production connections out of it.
The runtime uses no GitHub client or credential for this capability.

When the opt-in consumer sees a same-tenant planner reference with a pending
outbox row, it defers the message for five seconds. It neither calls the fixture
nor acknowledges the delivery. Once ingress confirms the send, a redelivery
can proceed through the same consumer.

The existing metadata router first identifies an unsupported planner namespace. The
planner dispatcher independently checks the operator-selected tenant and planner
namespace before invoking the processor. The processor separately checks the queued
signed delivery, binding, preview, observation, and receipt. An ackable processor
result permits queue deletion. Busy, uncertain, unavailable, invalid, cross-tenant,
and non-planner work is not acknowledged. A failed queue deletion leaves the result
unknown and replay uses the processor's durable receipt protocol. Review handoffs retain
their existing path. Shutdown awaits planner work before closing the database.

The synthetic endpoint accepts fixed JSON operations (`get-comment`, `get-issue`,
`get-permission`, `list-comments`, and `create-comment`) and returns fixture data.
Only `create-comment` represents an object mutation. The endpoint is trusted test
infrastructure. Responses are not real GitHub permission or readback evidence.
Responses have a size limit. The client cancels error bodies, rejects redirects and sends no
authorization headers or secrets. The fixture does not prove deployment readiness, a live comments-only
trial, or full #166 acceptance. A live queue integration needs separately reviewed
configuration, identity, credentials, and deployment controls.

The owned integration fixture uses PostgreSQL, the actual planner store and processor,
a loopback service, and a synthetic routing port. It exercises the queue orchestrator,
receipt and replay, denial, unavailable work, tenant/app isolation, and the finite
fixture route allowlist. It does not test real ingress, SQS, routing credentials, or
GitHub. Run it, along with the queue regression suite, with the following command.

```sh
CTR_PLANNER_DATABASE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/planner-queue.integration.test.ts test/planner-queue-dispatch.test.ts test/queue-orchestrator.test.ts
```

The disposable PostgreSQL prerequisites and `CTR_TEST_PG_BINDIR` follow the planner
service tests. The integration case skips without `CTR_PLANNER_DATABASE_TESTS=1`.
