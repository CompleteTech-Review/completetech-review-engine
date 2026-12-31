# Offline Helm startup probe timing budget comparison

`compareHelmProbeTimingBudgets` is an internal, deterministic helper that compares
caller-normalized `startupProbe` timing fields across retained workload containers
from two Helm renders (`before` and `after`).

## Supported input

Each render provides a `completeness` status (`complete`, `incomplete`, or
`failed`) and a list of templates. Each template contains a validated relative
path (at most 512 characters) and workload documents with non-negative safe
integer `documentIndex`, `kind`, `name`, optional `namespace`, and a list of
named containers.

Following `helm-named-probe-ports.ts`, input envelopes enforce a limit of 10,000
templates, 10,000 cumulative documents per render, 10,000 containers per
document, and identifier lengths up to 256 characters. Duplicate
`(template.path, documentIndex)` pairs, duplicate container names within a
document, and ambiguous `(kind, namespace, name, container)` identities within a
render are rejected with `invalid normalized input`.

## Behaviour and attribution

Containers are matched across renders by `(kind, namespace, name, container)`,
isolating identically named workloads in different namespaces (and distinguishing
an omitted namespace from a named namespace). Only retained containers present in
both renders are compared; added and removed containers are ignored. Observations
and findings are sorted deterministically so reordered inputs yield identical
results.

For each container's `startupProbe`:

- `absent`: `startupProbe` is `undefined`.
- `malformed`: `startupProbe` is not a plain object, or any present
  `failureThreshold`, `periodSeconds` (must be positive safe integers `>= 1`), or
  `initialDelaySeconds` (must be a non-negative safe integer `>= 0`) is invalid.
- `unresolved-default`: `failureThreshold` or `periodSeconds` is omitted. No
  Kubernetes default value is assumed.
- `resolved`: both `failureThreshold` and `periodSeconds` are valid positive
  safe integers. The nominal allowance is computed with `BigInt` multiplication
  and serialized as a decimal string so large products never suffer IEEE-754
  rounding.

`initialDelaySeconds` is tracked separately from the
`failureThreshold * periodSeconds` allowance. Changes limited to
`readinessProbe`, `livenessProbe`, or `initialDelaySeconds` do not trigger a
reduction finding.

When both sides are `resolved` and the `after` product is strictly smaller than
the `before` product (even if only one factor changes), a
`startup-probe-allowance-reduced` finding is emitted with the rendered resource
identity, container name, source template paths, document indices, exact decimal
allowance strings, and `allowanceDeltaSeconds`. Equivalent products are reported
as `unchanged`.

## Evidence ceiling and limitations

Only pairs of `complete` renders produce observations and findings, all tagged
with `evidenceLevel: 'static_tool'` and `nominalAllowanceOnly: true`. Incomplete
or failed renders return empty observations and findings with a
`render-unavailable` diagnostic.

This helper consumes synthetic or caller-normalized data only. It does not parse
Helm templates or YAML, run cluster probes, or measure real startup latency. The
`failureThreshold * periodSeconds` product is a nominal configuration allowance,
not an exact restart time or a measured failure.
