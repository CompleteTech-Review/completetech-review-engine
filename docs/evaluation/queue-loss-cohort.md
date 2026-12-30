# Queue loss cohort replay

`queue-loss-cohort.test.ts` runs four opaque tenant references through the real
`createQueueOrchestrator` and `createTemporalHandoffClient` functions. Its retained
handoff store and queue are local fixtures; queue visibility advances on a virtual
clock, so the replay does not use containers or wait for real leases.

The first reference accepts a start whose response is lost. Its receipt remains
available, and redelivery finds the same Temporal execution without issuing another
start. The second reference confirms its run but fails receipt deletion once; after
the 120-second simulated visibility interval, replacement processing reuses the
committed run and deletes the receipt. The third reference has a committed start
whose confirmation is unavailable; a replacement worker sees the pending handoff,
waits for the five-second visibility backoff, then confirms and acknowledges it.
The fourth reference stays permanently unavailable across three retries while the
other references progress.

Observed fixture counts: four references and four prepared handoffs; six start
requests across four deterministic workflow identities; three distinct confirmed
runs; four confirmation persistence calls (including replay after the failed
delete); three ultimately deleted receipts; and no delete for the unavailable
handoff. The third reference's initial start identity is retained as fixture state,
representing work accepted before the worker replacement. These are replay counts,
not an approved service level objective or production capacity measurement.

Focused command: `pnpm --filter @ctr/worker exec vitest run
test/queue-loss-cohort.test.ts --maxWorkers=1`.

The replay demonstrates deterministic identity reuse, durable local state across
worker replacement, delayed acknowledgement after confirmation, safe recovery from
delete failure, and bounded retries for one unavailable handoff without blocking
unrelated tenants. It does not exercise a live SQS service, Temporal server,
PostgreSQL, provider outage, or production worker timing. Those integration and
operational outcomes remain unproven.
