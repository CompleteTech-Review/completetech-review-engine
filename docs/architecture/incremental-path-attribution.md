# Incremental review path attribution

`explainIncrementalReview` builds an offline explanation of the work selected by
`planIncrementalReview`. It snapshots the caller input once using own numeric
indices (matching the planner's consistency model), passes that snapshot to
`planIncrementalReview` to reuse all validation and selection rules, and then
attributes each selected agent to the exact literal changed paths in its scope.

For each matched path:

- `side: 'current'` identifies the current path of a change or rename. When the
  change is a rename, `previousPath` records the old path.
- `side: 'old'` identifies the previous path of a rename, with `currentPath`
  recording its new path.
- If a path is reused by another rename (for example, `a.ts -> b.ts` and
  `c.ts -> a.ts`), both sides are emitted instead of overwriting each other.
- Matches inside each agent entry are sorted deterministically by code unit
  (`path`, `side`, `currentPath`, `previousPath`). Paths are exact,
  case-sensitive literals.

The returned `verifications` list is preserved directly from
`planIncrementalReview`: every open finding is listed at `headSha`, including
findings outside every selected agent scope, and closed findings are omitted.

## Input limits

- Planner limits are enforced unchanged: at most `300` changes, `256` agents,
  `30,000` total agent scope paths, and `10,000` findings, with valid SHA-1 or
  SHA-256 commits of matching width and safe literal identifiers and paths.
- Attribution fan-out is bounded separately by
  `MAX_INCREMENTAL_ATTRIBUTION_MATCHES` (`10,000`). Callers may pass a smaller
  positive integer via `options.maxMatches`, never a value above the ceiling.
- Exceeding the match bound throws an error instead of returning a truncated or
  incomplete explanation.

## Evidence boundaries

This module is an offline planning explanation only. It does not authenticate
the caller, verify that the diff or finding set is complete, execute agents,
persist review history, resolve or regress findings, or introduce new routing
rules. A returned explanation is not evidence that a review ran or passed. Cross-commit
line anchoring and durable stale-SHA history remain separate work.
