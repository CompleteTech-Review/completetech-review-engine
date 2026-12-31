# Historical tier rollback validation

The offline replay test exercises a mapping history of A → B → A using only
synthetic store records and trusted inventory. Model IDs stay the same while
model versions, canonical identities, provider fingerprints and capabilities
change. The recording store verifies that each read uses the exact tenant and
mapping revision requested.

Each history point runs through `validateTierReadback`, then
`validatePinnedTierCapabilities`. The initial A pair is valid across both tiers.
The B revision rejects when a primary and a member in the other tier converge on
the same identity and provider. A B fallback that loses structured output is
rejected with its exact model revision in the diagnostic. During rollback, an
absent A model revision fails even when a newer revision of that model ID is in
the inventory; an alias for a later revision cannot fill that exact-revision
gap. Restoring A's original inventory validates the rollback, and its resolved
members and capability result match the first A snapshot. Previously returned
snapshots remain unchanged.

This proves historical, offline consistency for the supplied exact mapping,
model, alias, capability and vendor-policy records. It does not approve a model,
decide whether a historical mapping may be activated, resolve scope or
precedence, or authorize or perform activation. A trusted caller must establish
current tenant authority, the applicable mapping and policy, and the current
inventory. Any approval to activate a mapping remains a separate decision at an
authorized activation boundary.
