# ShipReady revalidated required-check explanation

`packages/review/src/shipready-check-explanation.ts` provides two internal
explanation entry points backed by one shared sanitized formatting path:

- `explainShipReadyWithRequiredChecks` (existing): delegates to
  `assessRequiredChecksWithHeadRevalidation` using
  `ShipReadyHeadRevalidationReaders`.
- `explainShipReadyWithRevalidatedRequiredChecks` (new): delegates to
  `assessRequiredChecksWithRuleRevalidation` using
  `ShipReadyRuleRevalidationReaders`.

Both validate the incoming `ShipReadySummary` with `ShipReadySummarySchema`
before calling any reader, preserve the parsed summary and computed decision
unchanged, format check entries through the shared `formatExplanation` helper,
sanitize untrusted display strings (`context`, `rulesetSourceType`, and
`rulesetSource`) with `sanitizePublishedText` in single-line mode, and return a
result validated by `ShipReadyCheckExplanationSchema`.

## Reader contracts

### `ShipReadyHeadRevalidationReaders`

Used by `explainShipReadyWithRequiredChecks`:

- `readBinding(): Promise<ShipReadyCheckBinding>` — returns the current pull
  request binding (`installationId`, `repositoryId`, `baseBranch`, `headSha`).
  Called before and after reading rules and checks.
- `readRules(binding): Promise<BaseBranchRulesProjection>` — returns the
  base-branch required-check projection once.
- `readChecks(headSha): Promise<CheckInventory>` — returns check runs for the
  head SHA once.

Use this contract when the caller only needs head/binding revalidation across
the read. Changes to the base-branch requirement set during the check read are
not detected by this reader contract.

### `ShipReadyRuleRevalidationReaders`

Used by `explainShipReadyWithRevalidatedRequiredChecks`:

- `readBinding(): Promise<ShipReadyCheckBinding>` — called before the first
  rules read and after the second rules read.
- `readRules(binding): Promise<ShipReadyRuleSnapshot>` — repeatable reader
  returning `{ complete: true, value: BaseBranchRulesProjection }` or
  `{ complete: false }`. Called before and after `readChecks`.
- `readChecks(headSha): Promise<CheckInventory>` — returns check runs for the
  head SHA between the two rules reads.

Call order enforced by `assessRequiredChecksWithRuleRevalidation`:

1. `readBinding()`
2. `readRules(rulesBinding)`
3. `readChecks(headSha)`
4. `readRules(rulesBinding)`
5. `readBinding()`

Reordered requirement lists with the same multiset of `(context, integrationId,
rulesetId, rulesetSourceType, rulesetSource)` tuples remain valid. Any change
in requirement membership, count, integration identity, ruleset provenance,
partial rules snapshot, rejected final read, or changed binding fails closed to
`status: 'unknown'` with an empty `checks` list.

## Uncertainty and fail-closed formatting

When either assessor returns `{ status: 'unknown', checks: [] }`, the shared
formatter emits:

- `requiredChecks.status: 'unknown'`
- `requiredChecks.checks: []`
- `requiredChecks.missingOrFailed: []`
- `requiredChecks.pending: []`
- `requiredChecks.uncertain` containing the unavailable-coverage message
- `requiredChecks.narrative` reporting `unknown` and unavailable coverage

This guarantees uncertainty cannot produce a stale `ready` narrative or
fabricate missing blockers.

## Scope and limits

Both entry points are internal offline helpers over injected readers. No public
package exports, policy definitions, branch rulesets, or GitHub API/token
integrations are changed. Live GitHub App authorization, repeatable ruleset
API reads, and publication remain outside this change.
