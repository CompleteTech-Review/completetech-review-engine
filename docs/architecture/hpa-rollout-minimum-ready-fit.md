# HPA rollout minimum ready fit

`compareHpaRolloutMinimumReadyFit` in
`packages/evidence/src/hpa-rollout-minimum-ready-fit.ts` compares caller-supplied
`base` and `head` snapshots of `HorizontalPodAutoscaler` minimum replica counts and
linked `Deployment` `RollingUpdate` `maxUnavailable` settings against declared
minimum available replica requirements.

## Input contract

Callers must authorize access and supply normalized, revision-bound inputs:

- `base` and `head` snapshots each carry a 40-character lowercase hexadecimal commit
  `sha`, an explicit `complete` boolean, `workloads` (at most 100 entries), and
  `hpas` (at most 100 entries).
- `requirements` carries at most 100 unique `(namespace, kind, name)` targets with
  an explicit nonnegative 32-bit integer `minimumAvailableReplicas` (or omitted/`null`
  to mark a missing requirement) and optional source `file`/`line` provenance.
- Workloads and HPAs carry non-empty `namespace`, `name`, `file` (at most 1024
  characters), and optional positive safe-integer `line` provenance. Names and kinds
  are bounded to 253 characters.
- Structurally malformed inputs, duplicate requirement targets, sparse arrays, lines
  without a file, invalid commit SHAs, or oversized lists throw
  `invalid HPA rollout minimum ready fit input` without mutating caller data.

## Target resolution and calculation

- Targets resolve strictly by exact `(namespace, kind, name)`. An HPA targets a
  workload in its own `namespace` with exact `target.kind` and `target.name`. No
  default namespace, case-insensitive matching, or cross-namespace linking is
  performed.
- Only exact `Deployment` workloads with an explicit `strategy.type === 'RollingUpdate'`
  and an explicit supported `rollingUpdate.maxUnavailable` are evaluated:
  - Nonnegative 32-bit integers (`0..2147483647`):
    `effectiveMaxUnavailable = min(maxUnavailable, minReplicas)`.
  - Integer percentage strings (`0%..100%`):
    `effectiveMaxUnavailable = floor(minReplicas * percent / 100)` using exact
    integer arithmetic, matching Kubernetes `GetScaledValueFromIntOrPercent` with
    `roundUp = false`.
  - When `minReplicas === 0`, `effectiveMaxUnavailable = 0`.
  - Configured lower bound at minimum scale:
    `minimumAvailableReplicas = minReplicas - effectiveMaxUnavailable`.
- Equivalent integer and percentage literals (for example, `25%` and `1` at
  `minReplicas = 4`, or `0%` and `0`) produce identical bounds.
- A finding is emitted only when a target transitions from sufficient in `base`
  (`before.minimumAvailableReplicas >= requiredMinimumAvailable`) to insufficient in
  `head` (`after.minimumAvailableReplicas < requiredMinimumAvailable`). Findings
  include the workload, autoscaler, requirement provenance, before/after bounds,
  computed `deficit`, `baseSha`, `headSha`, and `evidenceLevel: 'model_inferred'`.

## Inconclusive handling

The comparator never applies Kubernetes admission defaults or invents requirements.
Targets are reported under `inconclusive` (with no finding emitted for that target)
when:

- either snapshot has `complete: false` (all findings are suppressed);
- a requirement targets a non-`Deployment` kind;
- multiple workloads share a `(namespace, kind, name)` or multiple HPA entries
  target the same workload or share an HPA `(namespace, name)` identity;
- a Deployment linked to an HPA in `head` has no declared requirement, or a declared
  requirement omits `minimumAvailableReplicas`;
- the target Deployment or linked HPA is missing in either revision;
- `minReplicas` is omitted, `null`, or outside the nonnegative 32-bit integer range;
- `strategy` is omitted, non-`RollingUpdate` (such as `Recreate`), or unknown; or
- `rollingUpdate.maxUnavailable` is omitted, `null`, fractional, negative, above
  `100%`, or otherwise unsupported.

## Scope and limitations

- This check is intentionally separate from `PodDisruptionBudget` evaluation and
  `maxSurge` surge capacity calculations. Present, unchanged, or modified `maxSurge`
  values do not offset `maxUnavailable` deficits or change the computed lower bound.
- Results are deterministic, versioned (`HPA_ROLLOUT_MINIMUM_READY_FIT_VERSION`),
  and capped at `model_inferred`. They represent static manifest-derived
  configuration bounds and do not assert actual downtime, traffic loss, rollout
  failure, or runtime pod readiness.
- This module does not parse YAML, authenticate callers, contact a Kubernetes
  cluster, observe live replica counts, or evaluate scheduling, node capacity, or
  readiness probes.
- Shared package exports (`packages/evidence/src/index.ts`), specialist manifests,
  and Tier 0 sandbox wiring are unchanged; integrating this helper into an
  authorized specialist execution path remains follow-up work.
