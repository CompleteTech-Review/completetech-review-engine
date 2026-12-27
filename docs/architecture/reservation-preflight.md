# Offline reservation preflight

`admitReservation` is an internal source-module seam for an integrating server. It
checks authorization, provider capabilities, allowed region, spend headroom and
health in that order before calling the injected reservation function once. Each
evidence item carries the tenant and exact connection, provider, model version,
alias and region. Missing, malformed, expired, future-dated, mismatched or
longer-than-30-second evidence is denied with a fixed check name. A route change
requires new matching evidence. Cancellation before reservation, a five-second
read deadline, and dependency errors also fail closed with bounded reasons.

The server must authenticate the caller and obtain current, authoritative evidence
through `readEvidence`; request data cannot supply a grant, health or policy
assertion. The evidence source must bind all facts to the requested route and
choose meaningful validity periods. The operation validates a synthetic provider
request with the existing provider capability checker and evaluates the supplied
reservation headroom using `evaluateSpendGate`. The latter is an observation of
an existing reservation's headroom, not an atomic claim. The injected reservation
function must serialize and enforce current account limits independently. A
reservation failure can be ambiguous, so retries require the integrator's durable
idempotency contract. Cancellation or timeout after reservation begins cannot
prove that the reservation did not commit.

This module is not exported from the package root or wired into a workflow.
It does not resolve credentials, contact providers, or write a ledger. It does
not replace registry execution-time authorization, health, terms or provider
checks. An integrating service must handle revocation and changes between this
point-in-time decision and reservation or dispatch, and provide trusted sources,
atomic reservation and audit as appropriate. The offline tests use doubles and
prove neither live authorization nor concurrent database enforcement.
