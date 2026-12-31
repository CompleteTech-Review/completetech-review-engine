# Delivery schedule drain replay

`apps/worker/test/delivery-schedule-drain-replay.test.ts` drives the real
five-minute schedule, sweep, and redrive decision using an injected clock,
confirmed in-memory history, and deferred callbacks. Review and Planner expose
the same numeric delivery ID while retaining separate attempt histories. The
replay crosses the third confirmed failure and the capped backoff boundary,
checks every per-app metric against that history, and includes rejected alert
notifications and unresolved accepted requests.

Ticks that arrive while an alert or metric write is pending are skipped, so they
cannot add attempts or start another callback. Calling stop twice while the last
metric write is pending makes both callers wait for that write; after they
resolve, the cleared interval cannot start work. This demonstrates draining of
the in-flight schedule run and its awaited callbacks in one process.

This is an offline behavior check. It uses no real timer, GitHub request, durable
claim, alert service, or live metric exporter, and it does not change claim or
alert policy. Production persistence, transport behavior, and cross-process
coordination remain unproven.
