# Billing channel authority

Tenants can exist before billing onboarding. Once a billing account exists, its
authoritative channels must cover the current instant and all future time without
gaps; authoritative intervals may never overlap, including in historical data.
Intervals are half-open: a transition can end one channel at the exact instant the
next begins. Non-authoritative channels do not contribute to coverage.

Create an account and its first channel in one transaction. Schedule transitions by
closing the current open channel and inserting adjacent authoritative intervals in
the same transaction. The constraints are deferred to permit these transitions;
clients can force validation early with `SET CONSTRAINTS ALL IMMEDIATE`. Coverage
starts at the instant the check runs. A first channel that becomes effective
after the transaction begins can therefore satisfy the check at commit. Mutations
require read committed isolation and serialize per tenant. Deleting an account
removes the requirement, including when a tenant deletion cascades. The channel
table cannot be truncated because truncation bypasses the row-level checks.

Migration 0060 rejects existing overlaps and accounts without continuous present
and future coverage. Operators must inspect and explicitly resolve inconsistent
history before retrying; the migration does not infer the intended provider or
rewrite records. Rolling back restores the older open-row-only constraint.

`current_billing_channel()` returns the current effective channel for the tenant in
`app.tenant_id`. Before an account exists it returns `disabled` without creating an
account, entitlement, or payment record. A configured account with zero or multiple
current authoritative channels is an error, never a disabled fallback. An unknown
or invalid tenant context also fails. Intervals use the statement time and are
half-open, so the new channel applies at the transition instant.

The invoker needs SELECT privileges on tenants, billing accounts, and billing channels.
The function requires active row-level security on all three and read committed
isolation; bypass-RLS roles are rejected. It uses the existing tenant-session trust
boundary: the application must authenticate the tenant before setting its context,
and must not expose arbitrary SQL or arbitrary tenant context to untrusted callers.
Its single query observes the statement's committed snapshot and the caller's own
prior writes, as PostgreSQL read committed normally does. It does not invoke a payment
provider or change billing state. The downgrade removes this function.
