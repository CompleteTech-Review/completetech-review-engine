# Delivery listing round trip

`@ctr/github-app`'s internal `listInternal` seam reads GitHub App delivery metadata
through an injected local transport. The focused round trip test uses synthetic
Review and Planner App configurations and responses; it needs no worker imports,
network access, or real credentials. It checks the projected status record fields
(`id`, `deliveredAt`, `statusCode`, and `redelivery`), retains duplicate IDs in
page order, and keeps the two app reads independent. A status is successful only
when it is in the half-open range 200 through 300; status zero is valid metadata
and unsuccessful. Payload and other response fields are discarded.

A listing can read at most three pages. The client does not signal that a third
page was truncated, so even a successful result is a bounded snapshot and cannot
prove that all deliveries were observed. If any requested page fails, `listInternal`
rejects the listing rather than returning records accumulated from earlier pages.
The caller can then continue with an independent read for the other configured App.

This test establishes the local response-to-status shape and client failure
boundary only. Persistence, idempotency and reconciliation of observations remain
external. App identity checks that bind a delivery to an authorized tenant,
installation, or durable reconciliation record also remain external; a numeric
App delivery ID by itself does not establish those relationships. Live GitHub
access and credentials are not exercised.
