# Offline Helm probe termination grace period override comparison

`compareHelmProbeGraceOverrides` is an internal, deterministic helper that
compares the effective termination grace period after a failed `livenessProbe`
or `startupProbe` across retained workload containers from two Helm renders
(`before` and `after`).

## Supported workload shapes and input

Each render provides a `completeness` status (`complete`, `incomplete`, or
`failed`) and a list of templates. Each template contains a validated relative
path (at most 512 characters) and workload documents representing any normalized
Kubernetes workload carrying a pod-level container list (for example
`Deployment`, `StatefulSet`, `DaemonSet`, `Job`, `CronJob`, or `Pod`). Each
document provides:

- `documentIndex`: non-negative safe integer
- `workload.kind`: identifier (up to 256 characters)
- `workload.name`: identifier (up to 256 characters)
- `workload.namespace`: optional identifier (up to 256 characters)
- `workload.terminationGracePeriodSeconds`: optional non-negative safe integer
- `workload.containers`: array of named containers with optional
  `livenessProbe`, `startupProbe`, and `readinessProbe`

Callers may optionally pass `defaultTerminationGracePeriodSeconds` as a
non-negative safe integer to represent the default pod grace period when neither
a probe nor the pod specifies one. No Kubernetes default value is assumed.

Input envelopes enforce a limit of 10,000 templates, 10,000 cumulative documents
per render, and 10,000 containers per document. Duplicate
`(template.path, documentIndex)` pairs, duplicate container names within a
document, ambiguous `(kind, namespace, name, container)` identities within a
render, invalid paths, and invalid caller-supplied defaults are rejected with
`invalid normalized input`.

## Resolution and comparison semantics

For each retained workload container, `livenessProbe` and `startupProbe` are
evaluated and compared separately. `readinessProbe` is accepted on the input
shape so callers can pass full containers, and is excluded from observations and
findings.

Each probe side resolves in precedence order:

1. `probe.terminationGracePeriodSeconds` (source: `'probe'`)
2. `pod.terminationGracePeriodSeconds` (source: `'pod'`)
3. Caller-supplied `defaultTerminationGracePeriodSeconds` (source: `'default'`)
4. Otherwise `status: 'unresolved-default'` with
   `missingDefaults: ['terminationGracePeriodSeconds']`

No minimum duration is imposed: `0` is a valid non-negative safe integer. Any
present probe or pod `terminationGracePeriodSeconds` that is not a non-negative
safe integer marks that side `malformed` with the offending field path(s).

Containers are matched across renders by `(kind, namespace, name, container)`,
isolating identically named workloads across multiple namespaces and
distinguishing an omitted namespace from a named namespace. Container ordering
changes do not affect matching or output order. Observations and findings are
sorted deterministically by `(kind, namespace, name, container, probeKind)`.

When both sides are `resolved`, the effective delta is computed with `BigInt`
subtraction (`after - before`). Equivalent effective durations are reported as
`unchanged` even if their source changed or an underlying pod decrease was
masked by an explicit probe override. When the effective duration decreases, a
`probe-termination-grace-reduced` finding is emitted with source attribution
(`templatePath`, `documentIndex`), effective durations, delta, value sources,
and `responsibleField`:

- `'probe.terminationGracePeriodSeconds'` when a probe override changed, was
  added at a lower value, or was removed and fell back to a lower pod or
  default value.
- `'pod.terminationGracePeriodSeconds'` when the pod value decreased or fell
  back to a lower caller-supplied default.
- `'both'` when a probe override was removed and the pod value also decreased.

## Evidence ceiling and limitations

Only pairs of `complete` renders produce observations and findings, all tagged
with `evidenceLevel: 'static_tool'`. Incomplete or failed renders return empty
observations and findings with a `render-unavailable` diagnostic.

This helper consumes caller-normalized data only. It does not execute Helm,
parse YAML, access a Kubernetes cluster, or modify runner configuration.
