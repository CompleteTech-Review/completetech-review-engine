# Fallback substitution decision

The existing `validateFallbackList` validates an explicitly ordered list against a
same-tenant snapshot of exact model versions; it already preserves order, rejects
missing or duplicate references, and returns immutable copies. It does not decide
whether a substitution is permitted.

`decideFallbackSubstitution` in `packages/model-registry/src/fallback-list.ts` is a
pure decision seam. A trusted caller supplies the ordered, explicitly approved
exact references, a tenant-bound model snapshot containing registry provider IDs,
fingerprints and current availability, blocked model references and provider IDs
from the run's risk policy, and the registry fingerprints of every other reviewer
whose independence is required. Empty restrictions and reviewer lists are explicit
assertions by the caller. The caller must establish completeness, tenant binding,
policy authority, approval and freshness; this function cannot infer those facts.
The registry-derived fingerprint is checked against each provider ID. Duplicate
snapshot identities, duplicate approved references and malformed inputs fail the
entire decision. This seam is currently internal to the source module; package-root
export and workflow integration are future work.

Candidates are considered only in approved order. The fixed rejection precedence is
`model_blocked`, `provider_blocked`, `unavailable` (including a missing snapshot
entry), then `not_independent`. The first eligible candidate is returned with its
provider fingerprint and the ordered reasons for earlier rejections. Otherwise the
outcome is `no_candidate` with all rejection reasons, including an empty list when
nothing was approved. Models and accounts of the same provider share a fingerprint,
so different aliases do not establish independence. The function returns detached
model references and does not mutate inputs. Rejection codes and ordering provide
stable explanation data, not an audit record.

The decision is a point-in-time calculation, not authorization to invoke a model.
The integrating workflow must refresh and enforce applicable policy, registry and
admission state at use, retain the decision in an authorized audit record, and handle
concurrency and failures. Calls, reservations, circuit state and audit persistence are
outside this seam. No live provider, independence evaluation, or deployment is proven
by the offline tests. Issue #798's recording criterion remains open until integration
persists substitutions.
