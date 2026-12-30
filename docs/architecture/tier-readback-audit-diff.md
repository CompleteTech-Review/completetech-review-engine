# Tier readback audit diff

`projectTierReadbackAuditDiff` accepts two `TierReadbackSnapshot` values produced
by the validated readback flow and requires the caller to attest that both
snapshots represent the same mapping scope. It rejects tenant mismatches,
different tier sets, malformed snapshot metadata, and conflicting contents behind
an identical mapping or pool pin.

Tier identity comes from the tier key, so the projection is stable when callers
provide tiers in different array orders. For each tier it reports the old and new
mapping and pool pins, whether the primary member changed, fallback additions and
removals, fallback ordering changes, and whether changed pins alone account for
the revision. Member identity is limited to exact model ID and version plus the
trusted canonical identity; provider fingerprints and model payloads are omitted.

This is an internal pure projection. Scope equivalence is caller-confirmed; the
function does not resolve scope or precedence, persist an audit record, select or
route a model, or choose a vendor. It does not change package exports.
