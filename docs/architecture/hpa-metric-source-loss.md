# Offline HPA metric source loss comparison

`compareHpaMetricSourceLoss` is a bounded, deterministic internal helper in
`@ctr/evidence` that compares explicit `autoscaling/v2` `spec.metrics` sources
across two revisions for matching namespaced `HorizontalPodAutoscaler` objects.
It follows the source attribution and input-validation conventions of
`compareHpaReplicaEnvelope` without changing shared exports, specialist
manifests, tool execution or UI.

## Input assumptions and bounds

- `base` and `head` each carry a 40-character lowercase hexadecimal `sha` and up
  to 100 already parsed `changes`.
- Each change supplies a repository `file` path (up to 1,024 characters, trimmed
  length > 0), an optional positive safe integer `line`, and a decoded
  `manifest` object.
- At most 100 entries in `spec.metrics` per manifest and at most 100 label pairs
  in `matchLabels` per metric selector are inspected.
- Malformed envelopes, invalid SHAs, invalid paths, non-positive line numbers or
  oversized change batches throw `invalid HPA metric source loss input` before
  producing any observations.
- Callers must authorize access and bind both snapshots to the intended
  revisions.

## Matching and source identity

Only `autoscaling/v2` `HorizontalPodAutoscaler` objects are inspected; other
kinds and API versions are ignored. Matching requires exact, nonempty
`metadata.namespace` and `metadata.name` values without trimming or defaulting;
the same name in different namespaces never matches. Duplicate `(namespace, name)`
entries within either revision emit `inconclusive` (`duplicate-object`) and
suppress metric comparison.

Objects present in both revisions are checked in order:

1. `spec.scaleTargetRef` must have nonempty `apiVersion`, `kind` and `name`
   values in both revisions; otherwise `inconclusive` (`invalid-target`) is
   emitted and metrics are not compared.
2. When `scaleTargetRef` differs between revisions, `target-changed` is emitted
   and metric comparison is suppressed.
3. If `spec.metrics` is omitted, `null` or `[]` in either revision,
   `inconclusive` (`metrics-omitted`) is emitted because effective metrics may
   involve defaulting. Non-array lists emit `invalid-metrics` and lists above
   100 entries emit `metrics-limit-exceeded`.
4. Each metric entry is canonicalized by source identity only (target type and
   value fields are ignored so target adjustments stay separate from metric
   removal):
   - `Resource`: `{ type, name }`
   - `ContainerResource`: `{ type, name, container }`
   - `Pods`: `{ type, name, matchLabels? }`
   - `Object`: `{ type, name, describedObject, matchLabels? }`
   - `External`: `{ type, name, matchLabels? }`
5. Selector `matchLabels` pairs are sorted canonically by key so label order
   never produces false removal. Non-empty or non-array `matchExpressions`,
   unknown selector keys, non-object `matchLabels`, non-string label values or
   more than 100 label pairs emit `inconclusive` (`unsupported-selector`).
6. When `head` contains any unparsed metric entry, `metric-source-removed` is
   suppressed for that controller so an unparseable replacement selector or
   metric kind cannot produce a false removal.
7. Otherwise, each distinct valid source identity in `base` absent from `head`
   emits `metric-source-removed` with `metricIndex` (0-based in `base`),
   `source`, `baseSha`, `headSha`, and the head entry's `file` and optional
   `line`.

## Evidence ceiling and limits

Observations are deterministically sorted and carry `evidenceLevel:
'model_inferred'`. Explanations describe only explicit declared manifests and
do not assert defaults, live cluster state, metrics-server availability, load
test execution or deployability. This helper does not parse YAML, authenticate
callers or connect to Kubernetes. Connecting it to an authorized specialist run
remains integration work.
