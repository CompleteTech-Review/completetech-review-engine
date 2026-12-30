# Stripe webhook reference storage audit

This audit exercises `POST /webhooks/stripe` through Fastify using locally constructed,
synthetically signed event bodies. It places sentinel strings in nested payment details,
expanded customer records, metadata and unrelated event and invoice fields, then inspects
the complete `PaymentProviderEventInput` passed to the sink, the public HTTP responses and
captured application logs.

The tested invoice shapes are the legacy top-level `subscription` reference and the
`parent.subscription_details.subscription` shape. The basil fixture uses an expanded
subscription object; both fixtures use an expanded customer object. The assertions pin the
entire retained input: provider, event id and type, event creation time, live mode, API
version, invoice id and kind, customer reference, subscription reference, status and
integer amount with upper-case currency. Repeated delivery is inspected at both sink calls
and acknowledged as an already processed duplicate. A failing sink is checked for a
generic 503 response and for absence of its thrown detail in logs.

The route verifies the synthetic signature, projects the event to this allowlist and sends
only that projection to `StripeEventSink`. Customer and subscription objects are reduced
to their reference ids. Nested payment details, customer attributes, metadata, and other
unrelated fields are not retained, returned, or logged in these tested paths. Changing the
projection changes the immutable replay claim and needs a replay compatibility plan; this
audit therefore asserts the complete retained field set.

This is a limited test of webhook storage and public/log output for synthetic requests. It
uses no real card data and does not test hosted checkout or portal request/response storage,
other application storage paths, live Stripe deliveries, or processor behavior. It is not a
full compliance assessment. Checkout and portal storage need a separate data-flow audit,
and a full compliance assessment requires the organization's broader systems, controls and
evidence to be reviewed by the responsible team.
