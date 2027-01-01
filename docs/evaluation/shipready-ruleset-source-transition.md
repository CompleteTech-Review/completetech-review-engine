# ShipReady ruleset source transition matrix

This document describes the local regression matrix in
[shipready-ruleset-source-transition.test.ts](../../packages/review/test/shipready-ruleset-source-transition.test.ts).
It exercises `compareRequiredChecksAcrossHeads` with real rule revalidation
(`assessRequiredChecksWithRuleRevalidation`) and scripted `readBinding`,
`readRules`, and `readChecks` readers when required checks keep the same
`context` (`ci/build`) and `integrationId` (`501`) while ownership moves
between rulesets.

No production code, external corpus files, release floors, or live services
are changed or consulted.

## Requirement identity

Every entry is labeled independently using the full 5-field requirement identity:

- `context`
- `integrationId`
- `rulesetId`
- `rulesetSourceType`
- `rulesetSource`

## Matrix cases

| Case ID                                               | Before rulesets            | After rulesets             | Runs (`ci/build`)               | Expected classification                                                    | Before / After overall |
| ----------------------------------------------------- | -------------------------- | -------------------------- | ------------------------------- | -------------------------------------------------------------------------- | ---------------------- |
| `direct-ownership-transfer-passing`                   | `orgSource`                | `repoSourceA`              | `501: success` / `501: success` | `retired` (`orgSource`), `newlyRequired` (`repoSourceA`)                   | `ready` / `ready`      |
| `overlapping-sources-both-retained-reordered`         | `orgSource`, `repoSourceA` | `repoSourceA`, `orgSource` | `501: success` / `501: success` | `retained` (`orgSource`), `retained` (`repoSourceA`)                       | `ready` / `ready`      |
| `remove-one-overlapping-source-other-remains-passing` | `orgSource`, `repoSourceA` | `repoSourceA`              | `501: success` / `501: success` | `retained` (`repoSourceA`), `retired` (`orgSource`)                        | `ready` / `ready`      |
| `remove-one-overlapping-source-other-remains-failing` | `orgSource`, `repoSourceA` | `repoSourceA`              | `501: failure` / `501: failure` | `retained` (`repoSourceA: failed`), `retired` (`orgSource: failed`)        | `blocked` / `blocked`  |
| `simultaneous-source-and-status-pass-to-fail`         | `orgSource`                | `repoSourceA`              | `501: success` / `501: failure` | `retired` (`orgSource: passed`), `newlyRequired` (`repoSourceA: failed`)   | `ready` / `blocked`    |
| `simultaneous-source-and-status-fail-to-pass`         | `orgSource`                | `repoSourceA`              | `501: failure` / `501: success` | `retired` (`orgSource: failed`), `newlyRequired` (`repoSourceA: passed`)   | `blocked` / `ready`    |
| `absent-check-remains-blocker-across-source-transfer` | `orgSource`                | `repoSourceA`              | none / unrelated `999: success` | `retired` (`orgSource: missing`), `newlyRequired` (`repoSourceA: missing`) | `blocked` / `blocked`  |
| `source-transfer-from-passing-to-missing-blocker`     | `orgSource`                | `repoSourceA`              | `501: success` / none           | `retired` (`orgSource: passed`), `newlyRequired` (`repoSourceA: missing`)  | `ready` / `blocked`    |
| `ruleset-id-change-only`                              | `repoSourceA`              | `repoSourceB`              | `501: success` / `501: success` | `retired` (`repoSourceA`), `newlyRequired` (`repoSourceB`)                 | `ready` / `ready`      |
| `ruleset-source-type-change-only`                     | `repoSourceA`              | `repoSourceDiffType`       | `501: success` / `501: success` | `retired` (`repoSourceA`), `newlyRequired` (`repoSourceDiffType`)          | `ready` / `ready`      |
| `ruleset-source-name-change-only`                     | `repoSourceA`              | `repoSourceDiffName`       | `501: success` / `501: success` | `retired` (`repoSourceA`), `newlyRequired` (`repoSourceDiffName`)          | `ready` / `ready`      |

Additional deterministic assertions cover:

- **Revalidation drift:** If `readRules` returns `orgSource` on the first read
  and `repoSourceA` on the second read for either `before` or `after`,
  `compareRequiredChecksAcrossHeads` returns
  `{ status: 'withheld', reason: 'unknown_assessment', ... }` with the drifting
  side collapsed to `{ status: 'unknown', checks: [] }`.
- **Ordering invariance:** Reversing overlapping requirement ordering produces
  identical `status`, `before.status`, `after.status`, `unchanged`, `changed`,
  `newlyRequired`, and `retired` outputs.
- **No merge verdict:** Compared results do not include `verdict` or `approved`.

## Independent scoring and misattributed control

Each compared case is scored against literal expected `(bucket, fullIdentityKey, status)` labels
where `retained` combines `unchanged` and `changed`, while `retired` and
`newlyRequired` keep their exact bucket and observed status.

- The real `compareRequiredChecksAcrossHeads` output scores `22/22` true
  positives, `0` false positives, `0` false negatives (precision `1`, recall
  `1`, exact match on `11/11` compared cases).
- A deliberately misattributed control that pairs requirements by
  `(context, integrationId)` only (ignoring `rulesetId`, `rulesetSourceType`,
  and `rulesetSource`) is scored against the same labels and is asserted to have
  lower exact-match count, non-zero false positives and false negatives, and
  precision and recall below `1`.

Revalidation drift controls are checked separately and excluded from the
compared classification score.

## Reproduction command

Run the targeted Vitest suite with one worker:

```bash
pnpm --filter @ctr/review exec vitest run --maxWorkers=1 test/shipready-ruleset-source-transition.test.ts
```

## Limits

- Uses deterministic local synthetic readers only; no live GitHub API calls,
  credentials, or repository rulesets are exercised.
- Does not establish API permissions, cross-head atomicity, or freshness
  guarantees against concurrent GitHub changes after the final read.
- Not an external golden corpus, model evaluation, or release floor; live
  integration and representative corpus runs remain open on the tracking issues.
