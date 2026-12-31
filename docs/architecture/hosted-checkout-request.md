# Hosted checkout request

`createHostedCheckoutRequester` is an offline API seam that prepares a Stripe
hosted checkout session through an injected provider. It requires Stripe mode, an
allow decision from trusted payer authority, normalized stable purchase and
product references, and trusted HTTPS success and cancel destinations. It resolves
the submitted plan code and cadence against the current server catalog and mapping;
the client cannot supply a processor price reference or amount.

The stable purchase reference is the provider idempotency key. The requester binds
each purchase to its payer, product, resolved plan, cadence, amount, currency and
price reference for its lifetime. Concurrent identical calls share the in-flight
operation. A retry after an unavailable or ambiguous provider result retains that
binding and asks the provider for the same purchase again. Provider implementations
must return the existing session for an identical key and reject conflicting reuse.
This in-process binding is not durable across restarts; a production adapter must
provide durable idempotency and conflict detection.

The handoff contains only a bounded session reference and HTTPS redirect URL. The
raw provider result is discarded and the module stores no hosted URL. Provider
exceptions, missing sessions and malformed results return `unavailable`; they do
not trigger a new purchase reference. A browser success redirect is not payment
evidence: `decidePurchaseConfirmation` keeps it pending when there are no verified
observations.

This module does not perform network I/O itself, implement a Stripe SDK, expose a
public route, persist sessions, create entitlements or verify payment observations.
The injected provider and caller must supply durable idempotency, authoritative
catalog and payer data, appropriate URL configuration and verified observations.
Live checkout and entitlement behavior remain unproven.
