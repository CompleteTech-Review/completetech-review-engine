# Offline Helm probe success thresholds

`projectHelmProbeSuccessThresholds` checks a single caller-normalized
`HelmProbeTimingRender`. It uses the same template path, document index,
workload kind, namespace, name and container name as the
[startup timing comparison](helm-probe-timing-budget.md). Each observation
and finding also identifies the probe kind. The helper sorts by path, numeric
document index and container name, then lists startup, liveness and readiness
in that order. An omitted namespace stays distinct from a named one.

## Threshold rules

[Kubernetes probe configuration](https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/#configure-probes)
defaults `successThreshold` to one. An absent probe produces no observation.
For a present probe, the helper distinguishes the following cases.

- An omitted field yields `defaulted` with an effective value of one.
- Startup and liveness require exactly one. Any other explicit safe integer,
  including zero or a negative value, yields a `violation` and an
  `invalid-probe-success-threshold` finding with the observed and required values.
- Readiness accepts any positive safe integer. A nonpositive readiness value
  is malformed. Readiness never produces an exact-one finding.
- A field explicitly set to `undefined`, an accessor or a string beginning
  with `{{` yields `unresolved`. Other strings (including quoted numbers),
  nulls, fractions, unsafe integers and other invalid values yield `malformed`,
  as do probes outside the supported plain object shape. Neither status
  produces a finding or copies the raw value into evidence.

## Limits

Each render allows up to 10,000 templates, 10,000 documents and 10,000
containers in total. Template paths must be relative and at most 512 characters,
identifiers at most 256 characters and document indices nonnegative safe
integers. Invalid coordinates, repeated path and document index pairs, and
duplicate workload and container identities cause an `invalid normalized input`
error. Failed or incomplete renders return only a `render-unavailable` diagnostic
and no probe conclusions.

Evidence is capped at `static_tool`. The caller supplies the render, its
completeness and normalization. This internal helper does not execute Helm,
parse YAML, run probes, estimate readiness timing or verify cluster health.
It makes no claim about tool execution in a sandbox or CI.
