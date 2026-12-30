# Reservation validation deadline

Reservation preflight uses one five-second deadline measured with the monotonic
clock. The evidence read is bounded by an abort signal and checked against the
deadline when it returns. Synchronous evidence validation and the final
wall-clock freshness checks also consume that same time budget. Immediately
before calling the reservation function, preflight checks cancellation and the
monotonic deadline again; reaching the deadline is expired. An expiry returns
the existing bounded `unavailable` result and does not invoke reservation. A
caller cancellation returns `cancelled`.

The monotonic deadline complements the wall-clock checks for evidence
`checkedAt` and `validUntil`. It does not replace any of the five admission
checks: authorization, provider capabilities, region, spend headroom and health
remain bound to the same selection and are evaluated in order. The reservation
function is still responsible for atomic spend admission. This offline boundary
does not implement administrator policy, external evidence sources or actual
spending.
