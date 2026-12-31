# ShipReady head comparison

`compareRequiredChecksAcrossHeads` is an internal `@ctr/review` helper that reports a before-and-after inventory of required check outcomes across two review heads. It is not exported from the package entry point, does not change merge policy, and does not publish a verdict.

## Input assumptions

- Each snapshot provides a `binding` (`installationId`, `repositoryId`, `baseBranch`, `headSha`) and a set of injected `ShipReadyRuleRevalidationReaders`.
- Both bindings are cloned and frozen before any reader is called so caller mutations cannot rebind either read.
- Both snapshots must refer to the same `repositoryId`, `installationId`, and `baseBranch`. When they differ (or either binding cannot be cloned), the comparison returns `{ status: 'withheld', reason: 'scope_mismatch', ... }` without calling any reader.
- `assessRequiredChecksWithRuleRevalidation` is run separately for `before` and `after` using each snapshot's own readers.
- If either snapshot is `unknown` (for example due to a push during either read, a ruleset change during collection, a partial rules snapshot, an invalid binding, or a rejected reader), the comparison returns `{ status: 'withheld', reason: 'unknown_assessment', before, after }` without emitting diff lists.

## Pairing and transitions

Requirements are paired by the full identity used by `required-checks.ts` and `shipready-rule-revalidation.ts`:

- `context`
- `integrationId`
- `rulesetId`
- `rulesetSourceType`
- `rulesetSource`

Grouping by that 5-tuple keeps app-specific checks sharing a context name separate, keeps provenance differences separate, ignores rule list ordering, and preserves duplicate requirement counts. Output entries are ordered deterministically by identity key.

- `unchanged`: paired requirements with the same observed status in both heads.
- `changed`: paired requirements whose observed status changed (`beforeStatus` to `afterStatus`).
- `newlyRequired`: requirements present only in `after` (including the new side of a renamed context).
- `retired`: requirements present only in `before` (including the old side of a renamed context). Retired checks are never treated as a pass; only their observed `beforeStatus` is recorded.

## Limits

This module reports an observed transition from two separate revalidated reads. It is not an atomic cross-head GitHub snapshot, and a push or ruleset change immediately after either final read remains possible. Tests use injected synthetic readers only and do not call live GitHub APIs or verify live authorization.
