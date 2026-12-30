# Offline PolicyAudit license control coverage

`projectLicenseControlCoverage` composes the existing ScanCode package inventory
reconciler and license policy control mapper. Callers provide both projected
results and two independently supplied snapshot identity strings. The strings
must be nonblank, bounded and exactly equal or projection fails. This prevents
joining observations that the caller says came from different snapshots; the
function does not verify either identity, digest, source, freshness or provenance.
The caller must establish those facts independently before supplying the values.

Reviewed package entries join to policy observations only by exact, case-sensitive
package name and version. Versions remain separate. Reviewed packages without
policy observations are marked `policyCoverage: 'missing'`. Policy outcomes for
unreviewed package identities are returned as unmatched outcomes and counted;
they are not attached to a nearby package. Duplicate identical policy observations
are represented once with an `occurrenceCount`, and the summary reports their
extra occurrences. Different outcomes, mapping states, or evidence levels remain
distinct.

Each package keeps the ScanCode status, detected expressions, normalized
expression, and license diagnostics separate from policy mapping status, rule
outcome, control IDs, and evidence level. Unknown license identifiers and
conflicting scan expressions therefore remain visible when a policy observation
also maps. Mapping status describes only whether an explicit mapping exists or
is ambiguous. Rule outcomes describe only the supplied normalized observation.
Neither implies license approval, violation, compliance, or a legal conclusion.
No missing observation is treated as a negative policy result.

The top-level `scan` field preserves the inventory's `evidenceLevel` and
provenance (`origin`, `tool`, and `version`). This keeps scan evidence distinct
from policy observation evidence and lets consumers distinguish executed scans
from caller-claimed or model-inferred inventory.

Output is stable under input permutation: packages sort by code-unit name and
version; expression lists sort by code units; observations and unmatched outcomes
sort by package name, version, rule ID, outcome, mapping status and control IDs.
The projection is bounded to 2,000 reviewed packages and 1,000 policy outcomes.

This is an offline composition seam. It does not execute ScanCode or OPA, parse
policy output, consult a license catalog, verify the supplied snapshot identities,
authorize a report, make a license decision, or access files or networks. The
caller remains responsible for trusted ingestion and snapshot binding.
