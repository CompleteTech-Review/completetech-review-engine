# Tier audit history consistency

`projectTierReadbackAuditHistory` validates a bounded, caller-ordered sequence
of `TierReadbackSnapshot` values (between 2 and 128 snapshots) for a single
caller-confirmed mapping scope and returns the ordered adjacent diffs produced
by `projectTierReadbackAuditDiff`.

Before constructing or returning any diff, it validates every snapshot in the
sequence using the same snapshot validation, tenant equality, tier-set equality,
and global mapping/pool pin consistency rules extracted from
`packages/model-registry/src/tier-readback-audit-diff.ts`:

- Every snapshot is checked for valid metadata, bounds, unique tier keys, valid
  SHA-256 provider fingerprints, and unique member references.
- Every snapshot must share the same tenant and exact tier-key set (tier array
  order within each snapshot does not affect output ordering or equality).
- Mapping revisions (`mappingId`, `mappingVersion`) are indexed globally across
  the entire sequence, so reusing a mapping revision across nonadjacent
  snapshots (for example `A -> B -> A`) or across tiers with a different pool
  pin or ordered member list is rejected.
- Pool revisions (`poolId`, `poolVersion`) are indexed globally across the
  entire sequence, so shared pools with identical ordered members (model ID,
  model version, canonical identity, and provider fingerprint) remain allowed
  while conflicting reuse across nonadjacent snapshots or tiers is rejected.
- Legitimate rollbacks (`A -> B -> A` with exact restoration) remain allowed.
- Failures throw the generic `Invalid tier readback audit diff` `TypeError`
  without leaking pin, tenant, or member details and return no partial history.
- Outputs reuse the existing audit projection and omit provider fingerprints.

Inputs remain caller-ordered; this helper does not infer chronological order,
resolve mapping scope or precedence, perform any durable audit write, activate
a mapping, or select a model or vendor. It does not change package exports.
