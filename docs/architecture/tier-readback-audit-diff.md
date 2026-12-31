# Tier readback audit diff

`projectTierReadbackAuditDiff` accepts two `TierReadbackSnapshot` values produced
by the validated readback flow and requires the caller to attest that both
snapshots represent the same mapping scope. It rejects tenant mismatches,
different tier sets, malformed snapshot metadata, and conflicting contents behind
an identical mapping or pool pin anywhere across both snapshots.

Mapping revisions (`mappingId` and `mappingVersion`) are indexed globally across
both snapshots: reusing the same mapping revision under a different tier name or
with a different pool pin or ordered member list is rejected. Pool revisions
(`poolId` and `poolVersion`) are checked independently across both snapshots:
a shared pool revision may be referenced by multiple tiers or distinct mappings
only when its ordered member data (model ID, model version, canonical identity,
and provider fingerprint) is identical everywhere it appears. Valid repeated
references and distinct versions remain allowed. Rejection errors use the
generic `Invalid tier readback audit diff` message without leaking pin or member
details.

Tier identity comes from the tier key, so the projection is stable when callers
provide tiers in different array orders. For each tier it reports the old and new
mapping and pool pins, whether the primary member changed, fallback additions and
removals, fallback ordering changes, and whether changed pins alone account for
the revision. Fallback additions and removals compare fallback membership only:
a model moved between primary and fallback is reported as a fallback removal or
addition. `orderChanged` compares the relative order of fallback models that
remain fallbacks on both sides; primary promotions or demotions do not count as
fallback reordering. Member identity is limited to exact model ID and version
plus the trusted canonical identity; provider fingerprints and model payloads
are omitted.

This is an internal pure projection. Scope equivalence is caller-confirmed; the
function does not resolve scope or precedence, persist an audit record, select or
route a model, or choose a vendor. It does not change package exports.
