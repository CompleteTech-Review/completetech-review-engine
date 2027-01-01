# ShipReady requirement reentry replay

This offline replay exercises a required check that is retired on an intermediate
head and reinstated on the next head. It is implemented in
[shipready-requirement-reentry.test.ts](../../packages/review/test/shipready-requirement-reentry.test.ts)
using the actual `compareRequiredChecksAcrossHeads` comparator and
`ShipReadyRuleRevalidationReaders` contract (which runs
`assessRequiredChecksWithRuleRevalidation` for each snapshot).

## Scenario

Three synthetic head snapshots share the same `installationId`, `repositoryId`,
and `baseBranch` (`main`), with distinct 40-character commit SHAs (`h1`, `h2`,
`h3`):

- **Control requirement (`ci/control`, integration `501`, ruleset `101`)**:
  required and passing on `h1`, `h2`, and `h3`.
- **Reentering requirement (`ci/reentry`, integration `502`, ruleset `102`)**:
  required and failing on `h1`, absent from the rules on `h2` (retired), and
  reinstated on `h3`.

The replay evaluates both adjacent pairs (`h1->h2`, `h2->h3`) and the outer pair
(`h1->h3`). Because `h1` fails `ci/reentry`, retiring it on `h2` records
`retired` with `status: 'failed'` rather than treating the retirement as a pass.

## Covered cases

1. **Matching passing reinstatement**: `ci/reentry` returns on `h3` with a
   matching passing check (`appId: 502`, `conclusion: 'success'`).
   - `h1->h2`: `control` in `unchanged`, `reentry` (`failed`) in `retired`.
   - `h2->h3`: `control` in `unchanged`, `reentry` (`passed`) in `newlyRequired`.
   - `h1->h3`: `control` in `unchanged`, `reentry` (`failed -> passed`) in `changed`.
2. **Missing, pending, and unsuccessful reinstatement**: `ci/reentry` on `h3`
   with no run (`missing`, head `blocked`), an `in_progress` run (`pending`,
   head `pending`), and a `failure` run (`failed`, head `blocked`, so `h1->h3`
   places `reentry` in `unchanged`).
3. **Changed provider constraint**: `ci/reentry` reinstated on `h3` with
   `integrationId: 503` instead of `502`. Because requirement identity includes
   `integrationId`, the old provider (`502`) is not accepted and `h1->h3`
   reports `502` as `retired` and `503` as `newlyRequired` (`missing` when only
   `502` runs, or `passed` when `503` runs).
4. **Unstable final rules**: `readRules` on `h3` drops `ci/reentry` between the
   pre-check and post-check reads. `h1->h2` remains `compared`, while `h2->h3`
   and `h1->h3` return `status: 'withheld'` with `reason: 'unknown_assessment'`
   and no partition arrays.
5. **One-to-one scoring and swapped-label miss**: literal inline expected
   memberships are matched one-to-one (multiset matching without
   double-counting). Honest labels score `precision = 1`, `recall = 1` with no
   missed or unexpected entries. Swapping the `h2` and `h3` labels produces a
   deterministic miss on `ci/reentry` while keeping `ci/control` matched.

All assertions confirm the comparator emits no merge decision fields
(`verdict`, `approved`, `mergeable`).

## Replay command

From the repository root:

```bash
pnpm --filter @ctr/review build && pnpm --filter @ctr/review exec vitest run --maxWorkers=1 test/shipready-requirement-reentry.test.ts
```

## Evidence limits

- Uses injected synthetic in-memory readers only; no live GitHub API, Checks
  API, Rulesets API, credentials, or installation tokens are accessed.
- Does not change readiness policy, comparator behavior, rule revalidation, or
  merge gating.
- Not an atomic cross-head snapshot; a push or ruleset change after the final
  read remains possible in live execution.
- Synthetic one-to-one scoring checks this replay fixture only and is not a
  production evaluation floor or real-repository precision/recall measurement.
