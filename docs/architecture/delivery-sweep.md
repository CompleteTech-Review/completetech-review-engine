# Delivery sweep

`sweepDeliveries` combines the bounded, sequential app observations with the pure
redrive policy. It deduplicates unsuccessful observations by app and delivery ID,
then asks the injected reader for complete authoritative attempt history and
unresolved request IDs. A missing, invalid or failed history read cannot establish
eligibility. An unresolved request blocks another request; a confirmed success
stops scheduling. The policy determines backoff and the persistent alert condition.
Observation counts are never attempt counts.

A retry decision is only a preliminary decision. The injected claim and redrive
operation must serialize concurrent sweeps for each app and delivery, atomically
revalidate complete current history, success, unresolved requests and eligibility,
and durably record a stable request identity before dispatch. It must deduplicate
requests and preserve a possibly dispatched request as unresolved after a timeout or
other ambiguous result, until authoritative evidence settles it. It returns
`accepted` only for an accepted request and `unavailable` when no request can be
accepted. A thrown error is treated as unavailable, not as evidence that dispatch
failed. These guarantees belong to the implementation of the injected operation;
this sweep does not provide a durable store or a lock.

Totals are per sweep: `observedFailures` counts distinct unsuccessful app/ID pairs;
`acceptedRequests` counts accepted calls; `alertConditions` counts pairs whose
history meets the policy's alert threshold, not notifications; `unavailableWork`
counts failed app reads, failed sink writes, and individual deliveries with missing
or invalid history, unresolved requests, or unavailable/failed submissions. These
units can overlap and are not a count of unique deliveries. Waiting and success are
not unavailable. Sink write failures do not suppress history reads or retry
eligibility; sink replay must be idempotent. No error contents are returned.
The bounded listing may omit deliveries, so totals cannot establish overall health.

The reader and claim operation must be backed by authorized durable evidence before
use in production. REST writes, tenant mapping, alert transport, metric export,
five-minute scheduling, operating parameters and live verification remain separate
work. Roll back by removing the unused sweep and its caller.
