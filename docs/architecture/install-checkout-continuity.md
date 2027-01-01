# Offline install checkout continuity

`createInstallCheckoutContinuity` joins the plan checkout request, purchase
confirmation decision and installation to payer link into one process local
scenario. `start` requires trusted payer authority from the checkout seam and
binds the caller's tenant, payer, product and stable purchase references to the
selection. Reusing a purchase with changed context is rejected. A hosted session
is only a browser handoff; an abandoned start or a return with no trusted
confirmation cannot create an installation link or entitlement proposal.

`complete` uses `decidePurchaseConfirmation` with the references captured at
start. Redirect state is not evidence. A matching verified event or
authoritative state can proceed even when the browser has not returned; a
cancelled observation cannot. Before linking, the request must retain the
purchase tenant and payer. `linkInstallationToPayer` then refreshes the
installer's trusted current authority twice, verifies payer authority, checks a
complete cross-tenant subscription snapshot and atomically compares the link.
Refused or quarantined links stop the flow. A matching duplicate link is an
idempotent replay.

Only an `evaluate` confirmation and a returned link proposal that exactly
matches the current link request are eligible for the audit port. The audit
record contains the original purchase references, sorted confirmation evidence
IDs and scoped installation link. Audit failure returns `audit_failed` and
exposes no proposal to a subsequent entitlement evaluator. Repeated completion
within this process returns the same result without repeating link or audit
side effects.

Authority by step:

1. Plan and price: the server's current public catalog and price mapping.
2. Checkout: trusted payer authorization, server configured HTTPS destinations
   and a provider that enforces stable purchase idempotency.
3. Confirmation: the caller authenticates, attributes and freshness-checks
   verified event or authoritative state observations. A browser redirect has
   no authority.
4. Installation link: current trusted installer authorization, independently
   verified payer authority, complete subscription ownership history and
   atomic persistence.
5. Audit proposal: an audit store that durably records the proposal before it
   is passed to entitlement evaluation. Entitlement evaluation remains a later
   authorized step and is not performed here.

The scenario state and duplicate completion cache are in memory and disappear
on restart. This module adds no payment persistence, public UI, production
authorization, processor integration or entitlement grant. Adapters must supply
durable idempotency, trusted observations and transactional audit/link storage.
Tests use local synthetic ports; live services, concurrent production storage
and entitlement behavior remain unproven.
