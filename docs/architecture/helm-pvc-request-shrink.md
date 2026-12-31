# Offline Helm PVC request shrink comparison

`compareHelmPvcRequestShrink` compares standalone `v1/PersistentVolumeClaim`
resources in two caller-decoded Helm renders. Each render is passed through
`projectHelmRenderInventory`, which checks the chart and revision binding between
the render and its normalized validation report. The two chart names and explicit
render context keys must match, and both renders must be complete before the
helper reports reductions. A retained claim is aligned by namespace and claim
name; template path and document index are preserved as source coordinates.

The helper compares only `spec.resources.requests.storage`. It does not inspect
StatefulSet templates, storage classes, bound volumes or cluster resources, and a
smaller request does not predict a change to an already bound volume. Claims
renamed or moved to another namespace are not matched. Duplicate standalone PVC
identities in either render are rejected as ambiguous.

The exact arithmetic subset accepts nonnegative integer or decimal strings up to
128 characters, followed by no suffix, `m`, `k`/`K`, `M`, `G`, `T`, `P`, `E`, or
`Ki`, `Mi`, `Gi`, `Ti`, `Pi`, `Ei`. Decimal suffixes use powers of 1000 and binary
suffixes use powers of 1024. Exponent notation, signs, whitespace, and other
Kubernetes quantity forms are unsupported; a retained claim with omitted storage
or an unsupported quantity is reported as inconclusive. Integer arithmetic uses
`bigint` rational values, so comparisons do not round large quantities.

The caller supplies decoded render documents, validation reports, and render
context keys. This helper does not authenticate who rendered them or establish
that Helm ran. Findings are capped at `static_tool` only after the helper's
inventory, revision, chart, completeness, and context checks pass. Failed or
incomplete renders and mismatched contexts produce no reductions. It is an
internal offline helper; package exports, execution, UI, and policy are unchanged.
