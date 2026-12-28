# Billing and usage preview

`/dashboard-preview/billing` presents four independent fictional examples: disabled,
external hosted checkout, GitHub Marketplace, and enterprise invoice. The page
shows an example plan and entitlement, used and reserved review units, remaining
capacity, scheduled changes and dated ledger entries. The hosted example is
exhausted and has a future downgrade; the Marketplace example has unavailable
usage and ledger data. Remaining capacity is the allocation less used and reserved
units, bounded at zero; it is unavailable when either input is missing. The
scheduled downgrade does not change the current entitlement in the example.

The fixtures are local presentation data, not catalog, pricing, account or policy
information. The preview component does not read billing configuration, sessions or
APIs, and performs no live actions. The shared root layout still reads `BILLING_MODE`
to decide whether to show the site-wide Test mode banner; the examples are independent
of that setting. The management destinations are descriptions only, with no checkout
or portal links. The preview cannot establish access, create a payment link, or
confirm payment. Authorized live billing data and actual management destinations
remain future work dependent on the dashboard API and entitlement catalog.
