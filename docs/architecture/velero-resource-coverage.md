# Velero resource coverage (RecoveryGuard)

`reviewVeleroResourceCoverage` compares caller-normalized backup observations with
an independently supplied list of required namespaced resources. It assesses exact
`(API group, resource, namespace, name)` identities and reports which enabled backups
cover each requirement and which explicitly exclude it. Namespace membership is
supplied by the caller; resource selection is evaluated independently from that
namespace scope.

## Selection and uncertainty

Each backup uses an explicit normalized selection mode: `all` selects every resource
kind before exclusions, while `listed` selects only exact included `(group,
resource)` pairs. Exact excluded pairs take precedence. The empty API group is the
core API group and is distinct from every named group. Only backups with
`scope: 'selected-namespaces'` are treated as applying to the supplied required
namespace resources. An uncertain scope, unresolved selector, or unknown backup
state is kept visible as uncertainty. Disabled backups are listed but never provide
coverage. Separate enabled backups can provide complementary coverage; one definite
covering backup establishes configuration coverage while other observations remain
listed.

Duplicate backup IDs with differing state or selection are conflicts. No version is
chosen. When no definite enabled backup covers a resource, unresolved selectors,
uncertain scope, unknown state, conflicting identity, or incomplete inventory yields
`unknown`; explicit exclusion, disabled-only, and absence are reported only when the
relevant inventory permits that conclusion.

Inputs are caller-normalized and bounded to 1,000 backups, 1,000 required resources,
1,000 included and excluded kinds per backup, and 10,000 total kind references.
Identifiers and group/resource strings are validated; duplicates within kind lists
are normalized. Malformed, duplicate-required, sparse, or oversized input throws a
generic `invalid normalized input` error. Outputs are sorted deterministically and
inputs are not mutated.

## Evidence and limitations

All results carry `evidenceLevel: 'model_inferred'`. This helper does not contact
Kubernetes, authenticate observations, inspect live Velero configuration, prove a
backup ran, verify stored backup data, or infer restore success or RPO compliance.
The caller must establish the provenance and completeness of backup observations,
required resources, and namespace scope. Unresolved selectors and uncertain scope
cannot be resolved by this module.

The helper is standalone and is not wired to package exports, a tool-pack sandbox,
the RecoveryGuard manifest, or UI. Live normalization, provenance binding, and
integration remain open to their owning callers.
