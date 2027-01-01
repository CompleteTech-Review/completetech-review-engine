# Offline Helm Deployment rollout deadline fit comparison

`compareHelmRolloutDeadlineFit` is an internal, deterministic helper that compares
caller-normalized `progressDeadlineSeconds` and `minReadySeconds` across
retained `Deployment` resources from two Helm renders (`before` and `after`).

## Supported input

Each render provides a `completeness` status (`complete`, `incomplete`, or
`failed`) and a list of templates. Each template contains a validated relative
path (at most 512 characters) and documents with non-negative safe integer
`documentIndex`, `resource.kind`, `resource.name`, optional
`resource.namespace`, and optional `progressDeadlineSeconds` and
`minReadySeconds`.

Following `helm-probe-timing-budget.ts`, input envelopes enforce a limit of
10,000 templates, 10,000 cumulative documents per render, and identifier lengths
up to 256 characters. Duplicate `(template.path, documentIndex)` coordinates
within a render are rejected with `invalid normalized input`. Non-`Deployment`
documents are validated for envelope integrity and ignored during comparison.

## Behaviour and attribution

Deployments are matched across renders by exact `(namespace, name)` identity,
isolating identically named Deployments in different namespaces (and keeping an
omitted namespace distinct from any named namespace). Observations, findings, and
diagnostics are sorted deterministically so reordered inputs yield identical
results.

Duplicate Deployment identities within either render are kept separate from
clean comparisons: all matching coordinates are recorded in a
`duplicate-identity` diagnostic for the affected revision, and the ambiguous
identity is excluded from `observations` and `findings`.

For each retained non-duplicate Deployment, each side is classified as:

- `malformed`: either present field is invalid (`progressDeadlineSeconds` must
  be a positive safe integer `>= 1`; `minReadySeconds` must be a non-negative
  safe integer `>= 0`).
- `omitted-default`: either or both fields are omitted (`undefined`). No
  Kubernetes default value is assumed. An `omitted-default` diagnostic is
  emitted to keep these pairs separate from clean comparisons.
- `valid`: both fields are explicit valid integers and
  `progressDeadlineSeconds > minReadySeconds`.
- `invalid`: both fields are explicit valid integers and
  `progressDeadlineSeconds <= minReadySeconds`.

Margins are computed with `BigInt` subtraction and serialized as decimal strings.
When a previously `valid` explicit pair becomes `invalid` in `after` (due to
reducing `progressDeadlineSeconds`, increasing `minReadySeconds`, or reaching
equality), a `rollout-deadline-not-above-min-ready` finding is emitted with the
Deployment identity, `affectedRevision: 'after'`, source template paths,
document indices, and both before/after values and margins. Unchanged invalid
pairs (`unchanged-invalid`), repaired pairs (`repaired`), and pairs that remain
valid (`valid`, including a one-second margin) do not emit regression findings.

## Evidence ceiling and limitations

Only pairs of `complete` renders produce observations and findings, all tagged
with `evidenceLevel: 'static_tool'` and `staticConfigOnly: true`. Incomplete or
failed renders return empty observations and findings with a
`render-unavailable` diagnostic.

This helper consumes synthetic or caller-normalized data only. It does not parse
Helm templates or YAML, simulate Kubernetes rollouts, or contact cluster APIs.
