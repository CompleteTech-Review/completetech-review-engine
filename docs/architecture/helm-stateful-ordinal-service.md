# Offline Helm StatefulSet ordinal service endpoint check

`checkHelmStatefulOrdinalServices` is an internal helper in `@ctr/evidence` that
compares retained explicit service endpoint references to individual
`apps/v1` `StatefulSet` pod DNS names against the rendered replica and starting
ordinal range across two normalized Helm renders (`before` and `after`).

## Input normalization and bounds

- Both renders carry `chart` (`name`, `version`), `renderRevision`,
  `completeness`, caller-provided `clusterDomain`, `statefulSets`, `services`,
  and `endpoints`.
- `renderContext.before` and `renderContext.after` must match, `chart.name` must
  match, and normalized `clusterDomain` values must match.
- Each collection (`statefulSets`, `services`, `endpoints`) is bounded to
  `10,000` entries. Template paths reject leading slashes and `..`/`.` segments
  and are capped at `512` characters. Numeric counts (`replicas`,
  `ordinalsStart`, `documentIndex`) must be non-negative safe integers, and
  `ordinalsStart + replicas` must stay a safe integer.
- `dnsName` and `clusterDomain` are lowercased with at most one trailing dot
  stripped. No whitespace is accepted.

## Verification before range evaluation

Before concluding that an endpoint's pod ordinal falls outside the rendered
range, the helper checks each side independently:

1. The normalized DNS name matches
   `<pod-name>.<governing-service>.<namespace>.svc.<cluster-domain>` with valid
   DNS labels. The pod name splits at the **last** `-` followed by a canonical
   non-negative integer (`0` or `[1-9][0-9]*`), preserving StatefulSet names
   that contain numeric suffixes (such as `app-1` vs `app-10` vs `app`).
2. Exactly one `StatefulSet` exists for `(namespace, statefulSetName)`.
   Namespaces are never inferred.
3. The StatefulSet's `serviceName` matches the endpoint's `<governing-service>`.
4. Exactly one `v1/Service` exists for `(namespace, governing-service)` with
   explicit `clusterIP: 'None'`.

If any step fails, the helper emits a deterministic diagnostic instead of
drawing an out-of-range conclusion.

## Ordinal range evaluation and attribution

- When `replicas === 0`, the valid range is empty (`null`) and any retained
  reference is reported with `reason: 'zero-replicas'` and
  `position: 'zero-replicas'`.
- When `replicas > 0`, the valid range is `[ordinalsStart, ordinalsStart + replicas - 1]`
  inclusive (`ordinalsStart` defaults to `0`).
- Only retained references that were in range in `before` and fall outside the
  range in `after` emit `ordinal-out-of-range` findings, classified as
  `scale-down`, `start-shifted`, `scale-down-and-start-shifted`, or
  `zero-replicas`, with `position` (`below-start`, `above-end`, or
  `zero-replicas`).
- References already out of range in `before` emit `already-out-of-range`
  diagnostics instead of transition findings.
- Unchanged valid references produce no findings or diagnostics.
- Incomplete or failed renders return `status: 'inconclusive'` with
  `findings: []` and a `render-unavailable` diagnostic.
- Every finding attributes both `before` and `after` sources for the endpoint,
  StatefulSet, and governing Service.

## Determinism and evidence limits

Findings and diagnostics are sorted deterministically so reordering inputs does
not change the output. All findings, diagnostics, and `evidenceCeiling` are
capped at `static_tool`.

This helper is strictly internal and offline. It performs no DNS queries, no
network requests, no Helm/kubeconform execution, and no cluster lookups. It
accepts caller-supplied normalized observations and does not independently
verify chart identity, template parsing, or runtime pod reachability.
