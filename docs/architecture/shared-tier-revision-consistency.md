# Shared tier revision consistency

When multiple agent voting groups in a single `validateTierReadback` call reference
the same versioned tier mapping (`tenant`, `id`, and `version`), the readback now
guarantees that every group sees the exact same ordered, validated, immutable member
list.

## Preflight consistency

During the existing ownership preflight—before any call to `store.getTierMapping`—
`validateTierReadback` records each requested mapping revision keyed by
`tierScopeInventoryKey(tenant, id, version)`. If a later group repeats that exact
revision with a different `tier`, `poolId`, `poolVersion`, or `sourceScope`,
readback fails immediately without reading from the store.

A repository or agent override that uses a different mapping `id` or `version` has
a distinct revision key and is validated as its own readback entry. Ownership
preflight and tenant/scope checks remain unchanged, and inheritance precedence
continues to be the caller's responsibility.

## Call-scoped immutable reuse

Within one `validateTierReadback` invocation, the first read of a revision validates
the stored row against the pin metadata and trusted model inventory, freezes each
member object and the ordered member array, and stores that frozen array in a local
`Map` keyed by `tierScopeInventoryKey(tenant, id, version)`. Subsequent groups that
pin the same revision reuse that frozen copy without issuing another store read, so
concurrent or changing store responses cannot give two agents different ordered
members for the same revision inside one readback.

The cache is strictly local to the function call. Nothing is retained across calls
or across tenants.

## Per-group independence

Independence validation still runs separately via `validateIndependentPools` for
every voting group. A fallback member in a shared organization mapping can therefore
pass for the first agent and still fail if it collides with the second agent's
verifier.

## Limits

- This check only coordinates repeated revisions within a single offline
  `validateTierReadback` call. It does not provide cross-call snapshot isolation,
  database transactions, or authoritative registry ownership verification.
- Inheritance precedence (which organization, repository, or agent pin applies) is
  still decided by the caller before calling `validateTierReadback`.
- No live database, service, or multi-tenant deployment evidence is established by
  the unit tests.
