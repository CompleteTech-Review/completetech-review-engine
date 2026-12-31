# Preset pull-request regrouping regression

`packages/evaluation/test/preset-pr-regrouping.test.ts` is an offline regression
covering how `baselineCostEvidenceReport` and `reviewLatencyByPullRequest` compute
per-pull-request denominators when identical recorded evaluation receipts are mapped
to different pull requests.

This regression adds no production code, changes no scoring policy, and produces no
launch metrics.

## Grouping example

Two pinned preset configurations share the same synthetic corpus digest:

- `standard@1` has four completed cases across two completed runs (`case-a1`,
  `case-a2` in run 1; `case-a3`, `case-a4` in run 2) plus one failed incomplete run.
  `case-a3` repeats the `head-a1` digest from `case-a1` in a separate run and carries
  a publication retry (`pub-a3-retry` at `350` ms) alongside an earlier verified
  receipt (`pub-a3-early` at `240` ms). `case-a4` has an admission without a
  publication (pending and late at `asOfMs = 500`, `deadlineMs = 100`).
- `standard@2` has two completed cases (`case-b1`, `case-b2`) in one completed run.

| Preset       | Case      | Cost (micros) | Admitted (ms) | Earliest verified (ms) | Duration (ms) | Merged PR      | Split PR       |
| ------------ | --------- | ------------- | ------------- | ---------------------- | ------------- | -------------- | -------------- |
| `standard@1` | `case-a1` | `120`         | `100`         | `260`                  | `160` (late)  | `org/alpha#42` | `org/alpha#42` |
| `standard@1` | `case-a2` | `300`         | `140`         | `210`                  | `70`          | `org/alpha#42` | `org/beta#42`  |
| `standard@1` | `case-a3` | `180`         | `180`         | `240`                  | `60`          | `org/alpha#42` | `org/beta#42`  |
| `standard@1` | `case-a4` | `60`          | `200`         | none (pending)         | none (late)   | `org/alpha#42` | `org/alpha#42` |
| `standard@2` | `case-b1` | `90`          | `100`         | `150`                  | `50`          | `org/alpha#42` | `org/alpha#42` |
| `standard@2` | `case-b2` | `150`         | `110`         | `190`                  | `80`          | `org/alpha#42` | `org/beta#42`  |

## Expected outcomes

1. **Cost totals stay fixed; per-PR averages change with the PR denominator.**
   - `standard@1`: total actual cost stays `660` micros. Average per PR drops from
     `660` (`1` PR) when merged to `330` (`2` PRs) when split across `org/alpha#42`
     and `org/beta#42`.
   - `standard@2`: total actual cost stays `240` micros. Average per PR drops from
     `240` (`1` PR) to `120` (`2` PRs).
2. **Earliest verified publication is recomputed within each `(repository, pullRequestNumber)`.**
   - When merged onto `org/alpha#42`, `standard@1`'s earliest verified review is
     `case-a2` (`publishedAtMs = 210`, `durationMs = 70`).
   - When split, `org/alpha#42` reports `case-a1` (`publishedAtMs = 260`,
     `durationMs = 160`, `late = true`) while `org/beta#42` reports `case-a2`
     (`publishedAtMs = 210`, `durationMs = 70`, `late = false`).
   - `standard@2` keeps `case-b1` on `org/alpha#42` (`150` ms, duration `50`) and
     assigns `case-b2` to `org/beta#42` (`190` ms, duration `80`).
3. **Quality counts and `inlineCommentsPerPr` remain unchanged.**
   - `groupedReceiptReport` computes precision, recall, blocking precision,
     false-block rate, and `inlineCommentsPerPr` over completed cases (`6 / 4 = 1.5`
     for `standard@1`, `2 / 2 = 1` for `standard@2`).
   - Regrouping case-to-PR mappings does not alter any quality count.
4. **Unresolved evidence remains explicit.**
   - The failed incomplete run stays listed under `incompleteRuns`.
   - `timeToFirstReview` stays `null` with `timeToFirstReviewStatus: 'not_measured'`.
   - In the second test case, an unmapped completed case leaves `costCoverage.complete`
     at `false` (`costPerPr: null`, `costPerPrStatus: 'not_measured'`) and appears in
     `unresolvedMappings`, while a mapped case without an admission increments
     `missingAdmissionCount` with `earliestVerifiedReview: null`.

## Limits

All inputs are synthetic, offline, caller-trusted, and single-tenant. This test does
not establish live GitHub delivery, durable receipt storage, or verified §18A
baseline metrics from `#409`.
