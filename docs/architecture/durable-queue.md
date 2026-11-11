# SQS adapter foundation

`@ctr/queue` exposes an SQS client with bounded, versioned opaque references. It
is not connected to webhook ingress or a consumer. A successful send means the
service accepted it; an error has an unknown outcome and retries can duplicate
messages. Consumers must make effects idempotent and delete using the latest
receipt only after processing succeeds. Never put webhook bodies or secrets in
references or diagnostics. Configure the region, queue URL, deadline and retry
limit explicitly. Inject an SDK client to use a local endpoint and test credentials.

The local compose stack pins LocalStack 4.2.0. CI runs synthetic queue contracts
against that local service, including poison-message redrive. Client restart is
not server persistence and emulation does not prove AWS durability or alert
delivery. Queue infrastructure, alert routing, real consumers, persistence and
acknowledgement remain future work. Revert this package and its CI/compose wiring
together to roll back; no deployed queue is created by this change.
