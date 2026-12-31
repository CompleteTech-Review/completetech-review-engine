# Offline Helm StatefulSet governing Service link check

`checkHelmStatefulServiceLinks` is an internal helper in `@ctr/evidence` that
checks normalized `apps/v1` `StatefulSet` `serviceName` references against `v1`
`Service` identities rendered in the same Helm render projection.

## Envelope binding and input subset

Input extends the `projectHelmRenderInventory` contract and delegates envelope
binding, path checks, identifier validation, document uniqueness, bounds
(`10,000` templates, documents, report entries, and observations), and schema
report diagnostics to it. The caller supplies an `observations` envelope carrying
the exact same `chart` (`name`, `version`) and `renderRevision`; any mismatch is
rejected before linking.

Each entry in `observations.statefulSets` and `observations.services` must bind
to an existing `(templatePath, documentIndex)` in the projected inventory with
the matching Kubernetes resource kind (`apps/v1` `StatefulSet` or `v1` `Service`).
Duplicate observation keys, unknown locations, wrong kinds, invalid
`clusterIP` values, and missing ownership evidence sources are rejected.

Arbitrary caller fields (such as raw manifest bodies or annotations) are never
copied into the result.

## Resolution rules

- Services are indexed by explicit `(namespace, name)` using exact string
  equality. Namespaces are never inferred (an omitted namespace is never treated
  as `default`).
- Identical service names in different namespaces remain isolated.
- When a `StatefulSet` omits its namespace, the link is reported as
  `unresolved-namespace` (`absent-namespace`) without checking against `default`
  or unnamespaced services.
- When more than one `v1/Service` in the render matches the same
  `(namespace, name)`, the link is reported as `ambiguous-service`
  (`duplicate-service-identity`) with all matching source locations sorted
  deterministically.
- When exactly one `v1/Service` matches:
  - `clusterIP: 'None'` resolves as `resolved` (explicitly headless).
  - Any other explicit `clusterIP` value (including `""`) is reported separately
    as `non-headless-service` (`non-headless-governing-service`).
  - An omitted `clusterIP` is reported as `unverified-service-type`
    (`cluster-ip-unknown`).
- When no `v1/Service` matches:
  - If a Service with the same name omits its namespace, the link is
    `unresolved-namespace` (`absent-namespace`) with no matched Services,
    regardless of ownership. Its namespace is not inferred.
  - `serviceOwnership.scope === 'chart-owned'` (with a required non-empty
    `source` identifier) reports `missing-chart-owned-service` when no such
    unresolved candidate exists.
  - `serviceOwnership.scope === 'external'` reports `outside-inventory`
    (`external-service-reference`).
  - Omitted or `unknown` ownership reports `unconfirmed-ownership`
    (`ownership-evidence-missing`) instead of claiming absence.
- A rendered `apps/v1/StatefulSet` with no observation entry is reported as
  `unobserved` (`service-name-unavailable`).
- When render completeness is `incomplete` or `failed`, the result is
  `status: 'inconclusive'` with `links: []` and a `render-unavailable`
  diagnostic while preserving `validationDiagnostics`.

## Determinism and evidence limits

Links, diagnostics, and matched service locations are sorted deterministically
so reordering templates, documents, or observation entries does not change the
output.

All links, diagnostics, and the top-level `evidenceCeiling` are capped at
`static_tool`. This helper runs strictly offline on caller-supplied normalized
data. It does not execute Helm or kubeconform, authenticate chart identities or
revisions, inspect raw manifest bodies, query a Kubernetes cluster, or make any
deployment, DNS, or runtime readiness claims. Ownership evidence is accepted
from the caller and is not independently verified.
