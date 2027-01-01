# Scheduled health and fallback expiry evidence

`scheduled-health-fallback-expiry.test.ts` joins the process-local runtime probe
schedule to the pure fallback decision using the same synthetic registry fixture.
The preferred and next approved exact model versions receive successful observations
120 seconds apart. At every selection instant, availability is calculated from that
version's recorded `healthy` status, `checkedAt`, and half-open validity interval
(`checkedAt <= now < validUntil`). A later observation for the other exact version
does not extend the first version's validity.

The test checks the preferred model immediately before its five-minute expiry, the
next model at that expiry, no candidate when both observations expire, and return to
the original approved priority after the preferred model is refreshed. A blocked
candidate remains rejected ahead of both models. At the selection points where a
candidate is selected, the test also invokes that exact candidate through the real
runtime admission path; after both observations expire, runtime admission rejects
without treating an old observation as current.

Freshness determines eligibility at a particular instant. Configured order determines
which eligible model wins; health changes do not reorder the approved list. The
fallback decision is still a point-in-time pure calculation, while runtime admission
rechecks health on invocation. This offline fixture changes no production scheduler,
provider activation, persistent data, retry policy, or authorization policy. It does
not establish deployed selection wiring, durable scheduling, live provider health, or
atomicity between a fallback snapshot and a later invocation.
