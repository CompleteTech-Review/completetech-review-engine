# Offline HPA scaling policy drift comparison

`compareHpaScalingPolicyDrift` is a bounded, deterministic internal helper in
`@ctr/evidence` that compares the effective one-period scale-up allowance across
two revisions for retained namespaced `autoscaling/v2`
`HorizontalPodAutoscaler` objects. It is separate from
`compareHpaReplicaEnvelope` and keeps public package exports unchanged.

## Input assumptions and bounds

- `base` and `head` each carry a 40-character lowercase hexadecimal `sha` and up
  to 100 already parsed `changes`.
- Each change supplies a repository `file` path (up to 1,024 characters, trimmed
  length > 0), an optional positive safe integer `line`, and a decoded
  `manifest` object.
- `currentReplicas` must be an explicit integer in `[1, 2147483647]`.
- `assumeNoRecentScaleEvents` must be explicitly `true`; the comparison assumes
  no recent scale events affect the one-period allowance.
- Each `spec.behavior.scaleUp.policies` array is bounded to 100 entries.
- Malformed inputs throw `invalid HPA scaling policy drift input` before
  emitting any observations.
- Callers must authorize access and bind both snapshots to the intended
  revisions.

## Resolution and comparison rules

Only `autoscaling/v2` `HorizontalPodAutoscaler` objects present in both
revisions (matched by exact nonempty `metadata.namespace` and `metadata.name`)
are compared. Other API versions, kinds, added-only and removed-only HPAs are
ignored.

1. Missing identity on `head` or duplicate `(namespace, name)` entries in either
   revision emit `inconclusive` (`missing-identity` or `duplicate-object`).
2. `spec.scaleTargetRef` must have nonempty `apiVersion`, `kind`, and `name`
   values in both revisions (`invalid-target`), match across revisions
   (`target-changed`), and not be shared by multiple HPAs in the same namespace
   (`ambiguous-target`).
3. `spec.maxReplicas` must be an explicit integer in `[1, 2147483647]`
   (`max-omitted` or `invalid-max`). `minReplicas` is intentionally excluded.
4. `spec.behavior.scaleUp.selectPolicy` must be explicitly `Max`, `Min`, or
   `Disabled`. Missing or invalid values are `inconclusive`.
5. For `Max` and `Min`, `policies` must be a non-empty array of `Pods` or
   `Percent` entries with positive 32-bit integer `value` and `periodSeconds` in
   `[1, 1800]`. All policies within and across revisions must share one common
   `periodSeconds`; otherwise `unequal-periods` is emitted. Policy order does
   not affect the result.
6. Per-policy increases use exact `BigInt` arithmetic:
   - `Pods`: `value`
   - `Percent`: `ceil(currentReplicas * value / 100)`
7. The raw allowance is `0` for `Disabled`, the maximum policy increase for
   `Max`, or the minimum for `Min`. Headroom is
   `max(0, maxReplicas - currentReplicas)`. Effective allowance is
   `min(rawIncrease, headroom)`.

## Distinguishing clamping from real reductions

- `allowance-reduced`: `afterEffectiveIncrease < beforeEffectiveIncrease` and
  `afterRawIncrease < beforeRawIncrease`. The `cause` field distinguishes
  `disabled`, `selection-policy`, and `policy-values`.
- `clamped-by-max-replicas`: `afterEffectiveIncrease < beforeEffectiveIncrease`
  while `afterRawIncrease >= beforeRawIncrease` (the drop comes from
  `maxReplicas`, not the policy).
- `policy-reduced-while-clamped`: `afterEffectiveIncrease ===
beforeEffectiveIncrease` while `afterRawIncrease < beforeRawIncrease` (both
  revisions are clamped to the same headroom).
- Equal, reordered, or higher allowances produce no observation.

## Evidence ceiling and limits

All observations carry `evidenceLevel: 'model_inferred'` and the top-level
result records `assumption: 'no-recent-scale-events'`. This helper does not
parse YAML, authenticate callers, connect to Kubernetes, model stabilization
windows or recent scale event history, validate replica envelopes, or predict
live controller behavior. Connecting it to an authorized specialist run remains
integration work.
