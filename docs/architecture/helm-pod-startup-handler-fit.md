# Offline Helm startup probe handler fit comparison

`compareHelmPodStartupHandlerFit` is an internal, deterministic offline helper
that checks whether declared `startupProbe` failure windows now expire strictly
before an explicit minimum startup duration supplied for the same container.

## Binding and matching

Each side (`before` and `after`) supplies a `projectHelmRenderInventory` input
and a list of caller-normalized container observations. Every observation must
bind to a rendered resource in that side's projected inventory by
`(templatePath, documentIndex)`. Unbound observations, duplicate
`(templatePath, documentIndex, container)` entries, invalid relative paths,
invalid identifiers, and inputs exceeding `HELM_POD_STARTUP_HANDLER_FIT_LIMIT`
(10,000) are rejected with `invalid normalized input`.

Containers are matched across renders by the bound workload's stable identity
`(apiVersion, kind, namespace, name)` plus `container` name. Template paths and
document indices may change between renders without breaking matching, while
different namespaces (and omitted versus named namespaces) remain isolated.
Duplicate workload identities across multiple documents on either side emit
deterministic `ambiguous-workload` diagnostics and suppress comparison for that
workload.

## Explicit timing and schedule model

No Kubernetes probe defaults are assumed. A container's `startupProbe` must
explicitly declare:

- `initialDelaySeconds`: non-negative safe integer (`>= 0`)
- `periodSeconds`: positive safe integer (`>= 1`)
- `failureThreshold`: positive safe integer (`>= 1`)
- `timeoutSeconds`: positive safe integer (`>= 1`)

Each container's minimum startup requirement (`minStartupDurationSeconds`) must
also be explicitly supplied as a positive safe integer (`>= 1`). Omitted fields
produce `unresolved-default` or `missing-requirement`; invalid values produce
`malformed`. An omitted `startupProbe` is recorded as `absent` and never
reported as a shortfall.

Under the documented `explicit-periodic-timeout-bounded` schedule model (using
exact `BigInt` arithmetic):

- `firstProbeStartSeconds = initialDelaySeconds`
- `finalFailureStartSeconds = initialDelaySeconds + (failureThreshold - 1) * periodSeconds`
- `finalFailureCompletionSeconds = finalFailureStartSeconds + timeoutSeconds`

This explicitly distinguishes final failure start from timeout completion:

- `shortfall`: `finalFailureCompletionSeconds < minStartupDurationSeconds`
  (definite shortfall even under full timeout)
- `boundary-completion`: `finalFailureCompletionSeconds === minStartupDurationSeconds`
- `overlap`: `finalFailureStartSeconds < minStartupDurationSeconds < finalFailureCompletionSeconds`
  (inconclusive because completion depends on probe response time)
- `boundary-start`: `finalFailureStartSeconds === minStartupDurationSeconds`
- `fits`: `finalFailureStartSeconds > minStartupDurationSeconds`

## Findings, evidence ceiling, and limitations

A `startup-probe-window-shortfall` finding is emitted only when a retained,
unambiguous container transitions from a non-shortfall state (`fits`,
`boundary-start`, or `boundary-completion`) in `before` to a definite
`shortfall` in `after`. Pre-existing shortfalls are reported as
`shortfall-persists` without emitting a new finding.

Incomplete or failed renders return `status: 'inconclusive'` with
`render-unavailable` diagnostics and empty observations and findings. All
outputs carry `evidenceCeiling: 'static_tool'` (and `evidenceLevel: 'static_tool'`
with `modelOnly: true` on observations and findings).

This helper consumes offline, caller-normalized fixtures only. It does not
estimate real container startup times, inspect runtime probe behavior, invoke
Helm, or change public package exports.
