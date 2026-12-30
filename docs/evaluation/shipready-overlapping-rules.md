# ShipReady overlapping base rulesets corpus

This document describes the synthetic golden corpus at
[corpus.json](../../fixtures/evaluation/shipready-overlapping-rules-v1/corpus.json)
and its test suite
[shipready-overlapping-rules.test.ts](../../packages/review/test/shipready-overlapping-rules.test.ts).

The corpus exercises the real rule revalidation reader
(`assessRequiredChecksWithRuleRevalidation`) and required check assessor
(`assessRequiredChecks`) with synthetic inputs only. It does **not** change
policy, consult GitHub, or set a release floor.

## Shared requirement shape

Every case starts from three base rulesets requiring the same check context
(`ci/build`) with distinct provenance and app restrictions:

| Ruleset ID | Source type    | Source                  | `integrationId` | Role     |
| ---------- | -------------- | ----------------------- | --------------- | -------- |
| `101`      | `Organization` | `example-org`           | `null`          | Wildcard |
| `102`      | `Repository`   | `example-org/service-a` | `501`           | Pinned A |
| `103`      | `Repository`   | `example-org/service-a` | `502`           | Pinned B |

The binding (`installationId: 71`, `repositoryId: 4201`, `baseBranch: "main"`,
`headSha: "1111...1111"`) stays fixed across every case.

## Cases

| Case ID                                       | Runs on `ci/build`                        | Ruleset change between reads | Wildcard (`101`) | Pinned A (`102`) | Pinned B (`103`) | Overall status |
| --------------------------------------------- | ----------------------------------------- | ---------------------------- | ---------------- | ---------------- | ---------------- | -------------- |
| `wildcard-ambiguous-pinned-determinate`       | `501: success`, `502: failure`            | None                         | `unknown`        | `passed`         | `failed`         | `unknown`      |
| `missing-producer-unrelated-namesake-blocked` | `501: success`, `999: success` (namesake) | None                         | `passed`         | `passed`         | `missing`        | `blocked`      |
| `missing-producer-unrelated-namesake-unknown` | `501: failure`, `999: success` (namesake) | None                         | `unknown`        | `failed`         | `missing`        | `unknown`      |
| `all-producers-pass-control`                  | `501: success`, `502: success`            | None                         | `passed`         | `passed`         | `passed`         | `ready`        |
| `pinned-ruleset-disappears-between-reads`     | `501: success`, `502: failure`            | Ruleset `103` removed        | —                | —                | —                | `unknown`      |
| `wildcard-ruleset-disappears-when-runs-pass`  | `501: success`, `502: success`            | Ruleset `101` removed        | —                | —                | —                | `unknown`      |

When rulesets drift between the first and second `readRules` calls,
`assessRequiredChecksWithRuleRevalidation` returns `{ status: 'unknown', checks: [] }`
even though `headSha` is unchanged and every run may have succeeded.

## How `unknown` stays distinct from success

- **Ambiguous wildcard (`wildcard-ambiguous-pinned-determinate`):** Both pinned
  requirements remain determinate (`passed` and `failed`), while the wildcard
  requirement sees contradictory conclusions and becomes `unknown`. Overall
  status is `unknown`, never `ready`.
- **Unrelated namesake (`missing-producer-unrelated-namesake-blocked` and `-unknown`):**
  A successful run from unrelated app `999` satisfies the wildcard (or makes it
  ambiguous when app `501` fails), but never satisfies pinned requirement `502`,
  which stays `missing`.
- **Ruleset drift (`pinned-ruleset-disappears-between-reads` and `wildcard-ruleset-disappears-when-runs-pass`):**
  Removing any ruleset between reads collapses the result to
  `{ status: 'unknown', checks: [] }`, keeping an unverified snapshot distinct
  from `{ status: 'ready', ... }`.

## Ordering invariance

The test suite runs every case across all permutations of `requirementsBefore`
and `runs`, asserting that overall `status` and every per-requirement
`(provenance, status)` pair remain identical regardless of reader ordering.

## Scope and limits

- Local synthetic inputs only; no GitHub API calls, credentials, or live
  rulesets are consulted.
- No assessment policy, reader implementation, or runtime behavior is changed.
- No release floor or evaluation pass/fail threshold is defined by this corpus.
