# Hosted payment recovery

`createHostedPaymentRecovery` is an internal API seam for an authorized payer
whose processor payment is missing. The caller supplies trusted payer authority
and a current server-owned account snapshot. The account and payer references
must match; only Stripe billing is accepted. A linked Stripe customer is sent to
the injected hosted portal provider for payment-method or invoice management. An
account with no linked customer is delegated to the existing hosted checkout
requester, which remains responsible for plan selection and stable checkout
idempotency. Ambiguous account state and all rejected requests fail closed.

Portal requests contain only the linked customer reference, an explicit purpose,
and a return URL that exactly matches the injected approved URL list. Provider
handoffs are accepted only when they contain a bounded session reference, an
HTTPS redirect without credentials, and a future expiration time. Expired,
malformed, missing, or failed handoffs return `unavailable`; provider errors and
raw provider objects are discarded. The module keeps no portal session state and
emits no diagnostics. Its request and provider contracts contain no card fields.

A portal return is navigation only. It does not update payment state, grant
access, or change entitlements; verified processor observations or confirmed
provider state remain necessary for those decisions. The caller must supply
current trusted account data, authorization, and approved destinations. There
are no browser routes, payment processing, provider credentials, or Stripe SDK
in this slice. Live provider behavior and durable provider-side session handling
remain unproven.
