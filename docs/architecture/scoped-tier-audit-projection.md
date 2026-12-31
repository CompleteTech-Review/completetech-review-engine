# Scoped tier audit projection

`projectScopedTierAuditDiff` connects two validated `TierScopeReadbackSnapshot`
values to `projectTierReadbackAuditDiff`. Both snapshots must cover the same
tenant, organization, repository and agent roster. Groups are aligned by agent ID
and sorted deterministically; within each group, tiers are aligned by tier key
through the existing audit projection, so reordered group or mapping arrays
produce identical output.

For every aligned tier, the projection preserves the existing mapping, pool,
membership, primary, fallback and `revisionOnly` fields and adds
`oldSourceScope`, `newSourceScope` and `sourceScopeChanged`. Source scope
changes (for example, organization inheritance changing to a repository assignment
or an agent override) are surfaced explicitly even when the underlying ordered
model list stays unchanged. Provider fingerprints and raw model payloads are
excluded from the returned output.

Malformed snapshots, mismatched tenants, organizations, repositories or agent
rosters, disallowed `sourceScope` entries, and conflicting contents behind an
identical mapping or pool revision are rejected without partial output.
Per-group comparison delegates directly to `projectTierReadbackAuditDiff`,
preserving its pin-consistency checks and error message; a cross-group pass
additionally rejects identical mapping or pool revisions that carry different
tier metadata or ordered members across sibling agents.

This is an internal pure projection. It does not resolve precedence, persist
audit records, store registry entries, activate mappings, or change package
exports.
