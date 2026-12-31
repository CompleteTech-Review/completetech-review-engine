# Tenant audit export row consistency

Each returned audit page is captured into server-owned scalar values before the
export evaluates its rows. Tenant identity, timestamp, actor and resource fields,
filter values, projected fields, and the next cursor are each read once from the
reader-owned page. Authorization scope, half-open time filtering, optional filters,
and output projection then use that captured page. Raw `details` are never read or
copied.

The whole captured page is validated before applying the output limit. An invalid
row anywhere on that page makes the result unavailable, even when it follows an
output overflow. Rows retain reader order, including tied timestamps. If a later
page read fails, the exporter returns unavailable without any earlier page's rows.
This provides consistency within each page; separate page reads remain separate
transactions and do not form a database snapshot. See [offline tenant audit
export](audit-export.md) for authorization and retention limits.
