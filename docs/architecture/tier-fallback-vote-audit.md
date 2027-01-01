# Tier fallback vote audit

`auditTierFallbackVotes` is an internal, read-only offline check that verifies a
caller-supplied record of completed vote selections against an immutable
`TierScopeReadbackSnapshot` produced by `validateTierReadback`.

Each selection must name its `agentId`, `tier`, exact mapping revision
(`mappingId`, `mappingVersion`), exact pool revision (`poolId`, `poolVersion`),
and exact model revision (`modelId`, `modelVersion`). Each selection is resolved
strictly within its own agent group in the snapshot:

- Borrowed selections referencing another agent's mapping, pool, or member are
  rejected.
- Stale or mismatched mapping, pool, or model versions are rejected, including
  when the model name matches another version in the mapping.
- Duplicate voting tiers within the same agent group are rejected.
- Incomplete required groups are rejected: every group in the snapshot must
  supply a valid selection for every mapping in that group.

For each resolved selection, the helper returns a deeply frozen audit record
with the source scope provenance, exact position (`primary` or `fallback`),
0-based `memberIndex`, 0-based `fallbackIndex` (`null` for primary), and the
trusted canonical `modelIdentity`. Provider fingerprints are omitted from the
returned audit record.

Output ordering follows the snapshot's group and mapping order regardless of
the order of caller-supplied selections. After resolving each group, the helper
calls `validateIndependentVotes` with every `vendorPairs` entry whose tiers are
both present in that group. Separate agent groups are evaluated independently
and are not merged into a single vote set.

This helper is internal and does not change package exports. It does not
resolve scope inheritance, activate providers, alter consensus rules, or persist
grants or audit records. Callers remain responsible for obtaining validated
snapshots from trusted inputs.
