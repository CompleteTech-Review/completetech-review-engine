# ShipReady rule-drift evaluation corpus

This synthetic offline corpus extends ShipReady evaluation beyond the head-only check corpus (`shipready-check-corpus.md`) by replaying labeled before-and-after base-branch rule inventories through `assessRequiredChecksWithRuleRevalidation`.

The fixture lives at `fixtures/evaluation/shipready-rule-drift-corpus-v1/corpus.json` and is replayed by `packages/review/test/shipready-rule-drift-corpus.test.ts`. It does not change readiness policy or call GitHub.

## Corpus cases

| Case ID                               | Scenario                                                                                             | Expected status |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------- |
| `stable-equivalent-reordered`         | Identical successful check list; second rules read reorders equivalent requirements                  | `ready`         |
| `changed-integration-id`              | Identical successful check list; second rules read changes `integrationId`                           | `unknown`       |
| `changed-ruleset-source`              | Identical successful check list; second rules read changes `rulesetSource`                           | `unknown`       |
| `changed-duplicate-multiplicity`      | Identical successful check list; same unique requirements and length, shifted duplicate multiplicity | `unknown`       |
| `stable-newly-required-missing-check` | Newly required `security-scan` check with no matching run, stable across both reads                  | `blocked`       |
| `partial-second-rules-read`           | Identical successful check list; second rules read returns `{ complete: false }`                     | `unknown`       |
| `moved-head-binding`                  | Identical successful check list and stable rules; second binding read reports a moved `headSha`      | `unknown`       |

All five drift, reorder, partial-read and moved-head cases reuse the exact same passing check runs so that only rule stability, completeness or binding stability determines the outcome.

## Scoring and validation

The test harness asserts the reader call sequence (`binding:1`, `rules:1`, `checks`, `rules:2`, and `binding:2`, or stopping after `rules:2` when the second rules snapshot is incomplete or drifted), exact aggregate assessment status, exact full requirement identity tuples (`context`, `integrationId`, `rulesetId`, `rulesetSourceType`, `rulesetSource`) with duplicate multiplicity preserved, and exact per-requirement check status.

The scorer enforces strict label hygiene:

- Rejects missing labels for any corpus case.
- Rejects unused labels that do not match a corpus case.
- Rejects duplicate case IDs or duplicate label entries.
- Tracks incorrect `ready` outputs separately (`falseReadyCount` / `falseReadyCaseIds`) whenever an assessment returns `ready` for a case whose label is not `ready`.

## Where unknown evidence stops short of a final policy verdict

An `unknown` required-check assessment (`{ status: 'unknown', checks: [] }`) indicates that observed evidence was unstable, incomplete or mismatched across the collection window. It is **not** a final merge-approval, review-conclusion or policy verdict:

- `unknown` means the check-readiness input cannot be trusted for the observed binding; it never asserts that checks failed or passed.
- A `ready` assessment confirms only that the observed required checks passed for a stable binding and rule snapshot inside the synthetic collection window. It does not approve a review, prove an atomic GitHub snapshot or authorize a merge.
- Changes occurring after the final binding read remain outside this observation window.
- Final review conclusions continue to depend on the full review evidence, policy and decision rules outside this corpus.

All fixtures and readers are synthetic and establish no live GitHub API behavior, authorization or model evaluation results.
