# Velero restore order comparison (RecoveryGuard)

`reviewVeleroRestoreOrder` compares an explicitly supplied ordered list of normalized
resource identities with supplied dependent-to-prerequisite relationships. Earlier
priority entries are interpreted as higher priority. For a relationship, the helper
reports when the dependent appears first, when the prerequisite appears first, or
when the effective comparison is unknown. A resource omitted from the supplied list
has unknown effective priority; the helper does not invent a position for it.

## Contract and supported subset

- The caller supplies one cluster and a target revision. Every priority entry and
  'the prerequisite relationship carries a revision and is compared only when it
  matches the target revision.
- Resource identity is API group, API resource, optional namespace, and object name.
  This keeps equal short names in different groups, namespaces, or resource kinds
  distinct. Cluster identity is the single cluster on the input.
- Each prerequisite means the dependent should follow the prerequisite. Unrelated
  entries between two listed resources do not affect their relative ordering.
- Repeated entries for a resource in the priority list are conflicting because the
  list gives that identity more than one position. Different revisions declared for
  the same prerequisite pair are also conflicting. Missing endpoints and revision
  mismatches leave the comparison unknown.
- Cycles in matching prerequisite declarations are surfaced as cycles. No ordering
  result from a cyclic graph is presented as a valid restore sequence.
- Inputs are bounded to 1,000 priority entries and 1,000 relationships, with at most
  10,000 resource references total. Identifiers are bounded ASCII strings. Sparse,
  malformed, or oversized input throws a generic error. Results are deterministic;
  caller input is not mutated.

## Evidence and limits

Every observation uses `model_inferred` evidence. This is an advisory comparison of
declarations. It does not establish API readiness, resource health, actual Velero
execution order, successful restoration, or recovery. No cluster was contacted and
no restore was run. In particular, a custom resource appearing before its supplied
custom resource definition prerequisite is a declared ordering concern, not a
readiness assertion.

## Integration status

This helper is standalone in `packages/evidence/src/velero-restore-order.ts`. Package
exports, policy, volume selection, live execution, and measured restore success are
outside this change.
