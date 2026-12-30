# Offline HPA replica envelope comparison

`compareHpaReplicaEnvelope` is a bounded, deterministic internal helper in
`@ctr/evidence` that compares explicit `spec.minReplicas` and `spec.maxReplicas`
declarations across two revisions for matching namespaced `autoscaling/v2`
`HorizontalPodAutoscaler` objects. It complements the baseline checks in
`packages/review/src/hpa-baseline.ts` without changing shared exports,
specialist manifests, tool execution or UI.

## Input assumptions and bounds

- `base` and `head` each carry a 40-character lowercase hexadecimal `sha` and up
  to 100 already parsed `changes`.
- Each change supplies a repository `file` path (up to 1,024 characters, trimmed
  length > 0), an optional positive safe integer `line`, and a decoded
  `manifest` object.
- Malformed envelopes, invalid SHAs, invalid paths, non-positive line numbers or
  oversized batches throw `invalid HPA replica envelope input` before producing
  any observations.
- Callers must authorize access and bind both snapshots to the intended
  revisions.

## Matching and replica range conventions

Only `autoscaling/v2` `HorizontalPodAutoscaler` objects are inspected; other
kinds and API versions are ignored. Matching requires exact, nonempty
`metadata.namespace` and `metadata.name` values without trimming or defaulting;
the same name in different namespaces never matches. Duplicate `(namespace, name)`
entries within either revision produce an `inconclusive` observation with
reason `duplicate-object` and suppress bound comparison.

Objects present in both revisions are checked in order:

1. `spec.scaleTargetRef` must have nonempty `apiVersion`, `kind` and `name`
   values in both revisions; otherwise `inconclusive` (`invalid-target`) is
   emitted and bounds are not compared.
2. When `scaleTargetRef` differs between revisions, `target-changed` is emitted
   and replica bound comparisons are suppressed.
3. Replica range validation reuses the baseline 32-bit integer conventions:
   - `minReplicas`: explicit integer in `[0, 2147483647]`. Zero is treated as a
     valid explicit minimum. `undefined` and `null` are `min-omitted`; any other
     non-matching value is `invalid-min`.
   - `maxReplicas`: explicit integer in `[1, 2147483647]`. `undefined` is
     `max-omitted`; `null` and any other non-matching value are `invalid-max`.
4. If explicit `minReplicas > maxReplicas` in either revision, `inconclusive`
   (`inverted-bounds`) is emitted and bound comparisons are suppressed.
5. Otherwise, `minReplicas` and `maxReplicas` are compared independently:
   - Lowered `maxReplicas` emits `max-lowered` with `before` and `after`.
   - Raised `minReplicas` emits `min-raised` with `before` and `after`.
   - Equal or wider bounds emit no observation.
   - Omitted or invalid values produce field-level `inconclusive` observations
     without substituting defaults.

## Evidence ceiling and limits

Observations are deterministically sorted and carry `evidenceLevel:
'model_inferred'`. Explanations describe only the explicit declared values and
do not assert capacity shortfalls, cluster defaults, workload cost, live cluster
state or CI execution. This helper does not parse YAML, authenticate callers,
connect to Kubernetes, run load tests or prove deployability. Connecting it to
an authorized specialist run remains integration work.
