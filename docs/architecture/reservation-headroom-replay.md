# Reservation headroom replay

`readSpendHeadroom` is the database read used to supply spend evidence to the
offline `admitReservation` preflight. The integrating server passes a tenant
query facade, tenant ID and reservation ID to the reader. The reader executes
`spend_headroom` through that facade and validates the returned reservation,
run, daily and monthly remaining micros. PostgreSQL bigint values may arrive as
decimal strings; only canonical, nonnegative safe integers are accepted.

The preflight binds this snapshot to the same complete provider selection and
validity window as its authorization, capability, region and health evidence.
It evaluates the requested maximum cost against every configured bound. Equality
is allowed, an unset cap does not constrain admission, and a closed reservation,
an exceeded bound or a failed read prevents the synthetic reservation callback.
The replay test covers exact-boundary numeric strings, each cap independently,
failed reads and a second fresh read after headroom changes for the same selection.

This is point-in-time evidence only. The snapshot does not claim headroom or
serialize concurrent callers, and it does not authorize provider dispatch.
Production reservation must independently make an atomic durable claim against
current limits before any paid effect. The test callback is synthetic and makes
no database reservation or provider request; it proves the wiring and refusal
behavior, not atomic admission or runtime enforcement.
