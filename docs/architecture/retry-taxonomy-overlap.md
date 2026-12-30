# Offline retry taxonomy overlap analysis

`analyzeRetryTaxonomyOverlap` detects contradictory `retryable` and `terminal`
classifications of the same concrete error across retry rules within a single
scoped `(repository, revision, operation)`. It expands caller-supplied finite
error groups and delegates concrete conflict detection to
[`validateRetryPolicies`](retry-policy-validation.md).

## Supported input subset

The caller supplies normalized synthetic or extracted records:

- `rules`: list of rule classifications, each with optional `source`
  (`repository`, `revision`, relative `path`, positive `line`), `operation`,
  `target` (`{ type: 'error', name }` or `{ type: 'group', name }`), and `kind`
  (`retryable`, `terminal`, or `unknown`).
- `groups`: list of finite category memberships with optional `source`, `group`
  identifier, and optional `members` list of concrete error identifiers. An
  empty `members` array explicitly states that the caller observed no concrete
  members; `undefined` marks the group's membership as unknown.
- `precedence` (optional): explicit scoped resolutions specifying `source`,
  `operation`, concrete `error`, and `winner` (`retryable` or `terminal`).

Matching always requires identical `repository` and `revision`. Rules, group
memberships, and precedence entries from different repositories or revisions are
never joined. Different operations sharing an error code are isolated and do
not conflict.

## Conflict detection and determinism

For each scoped `(repository, revision, operation, error)`, the helper expands
concrete error classifications from direct rules and matching finite groups.
Repeated equivalent classifications (same kind) do not produce a conflict. When
an unambiguous explicit precedence rule exists for that scoped operation and
error, only classifications matching `winner` are forwarded to
`validateRetryPolicies`. If multiple precedence rules disagree, the helper emits
an `unknown` diagnostic with reason `ambiguous-precedence` and leaves the
conflict unresolved.

Expanded per-operation, per-error records are passed through
`validateRetryPolicies` so each common conflicting error is reported at most
once with a representative sorted pair of rule source locations. Output
diagnostics carry `evidenceLevel: 'static_tool'`, `version`, and the underlying
`validatorVersion`, sorted deterministically independent of input order.

## Bounds and rejection rules

All arrays (`rules`, `groups`, `precedence`, `members`) and total group member
and expanded classification counts are capped at `1,000`. Identifiers are
restricted to 128 safe characters and paths to 512 relative characters. Sparse
arrays, malformed record shapes, raw error messages, and oversized inputs throw
`invalid normalized input`. Extra source fields are never copied into
diagnostics, and caller inputs are never mutated.

## Evidence limits

This helper is internal to `@ctr/evidence` and is not exported from the package
entry point, wired to the tool-pack sandbox, or connected to the UI. It operates
strictly offline on caller-normalized records and emits `static_tool`
diagnostics only. It does not infer precedence, vendor semantics, backoff
delays, or operational retry policies, and it runs no tests, drills, or live
systems. Partial inputs, missing source coordinates, unknown classifications,
unknown group memberships, and ambiguous precedence rules yield `status:
'inconclusive'`. Final review, severity, and approval decisions remain with
human reviewers and the product owner.
