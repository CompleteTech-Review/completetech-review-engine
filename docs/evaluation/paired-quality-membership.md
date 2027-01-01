# Paired quality membership index

`presetPairedQualityShift` compares two explicitly selected versioned groups on
identical mapped pull-request case and head coverage.

## Problem

Previously, `selectedPullRequests` was called separately for the left and right
groups and scanned every entry in `mappings` for every pull-request row in each
group. It also rebuilt the run and completed-case lookup tables twice and read
`input.evaluations` and `input.mappings` again after `presetPrFindingRatesReport`
had already validated them.

## Design

Before calling `presetPrFindingRatesReport`, `presetPairedQualityShift` validates
the input shape and takes a single canonical JSON snapshot of `input.left`,
`input.right`, `input.evaluations`, and `input.mappings`. Both validation and
pairing run against those same stable snapshots.

After selecting the left and right groups from `presetPrFindingRatesReport`,
`buildMembershipIndex` builds one shared index across both groups:

1. Map each unique `runId` to its first receipt (matching `groupedReceiptReport`
   deduplication for replayed receipts).
2. Map each `[runId, caseId]` from completed receipts to its result entry.
3. Scan the snapshotted `mappings` once and populate `casesByRunPr`, keyed by
   `JSON.stringify([runId, repository.trim().toLowerCase(), pullRequestNumber])`,
   retaining each distinct `caseId` with its `headDigest`, `truePositives`,
   `falsePositives`, and `falseNegatives`.

`selectedPullRequests` then resolves each group's pull-request rows in O(1)
average time per row against the shared index. Existing report shape, exclusion
reasons, sorting, unmapped counts, and `null` denominators are unchanged.
Storage and group selection policy are unchanged.

## Complexity

Let:

- `E` = number of evaluation entries
- `C` = total completed case results across unique runs
- `M` = number of case-to-pull-request mappings
- `L`, `R` = number of pull-request rows in the selected left and right groups
- `P` = number of distinct normalized pull-request keys across both groups (`P <= L + R`)
- `K` = total compared case entries across eligible pull requests (`K <= C`)

| Step                                      | Before            | After           |
| ----------------------------------------- | ----------------- | --------------- |
| Build run and case lookup                 | `O(E + C)` twice  | `O(E + C)` once |
| Associate mappings to selected PR rows    | `O((L + R) * M)`  | `O(M + L + R)`  |
| Sort distinct PR keys                     | `O(P log P)`      | `O(P log P)`    |
| Compare case/head coverage and sum counts | `O(K)`            | `O(K)`          |
| Caller input array element reads          | `(1 + L + R) * M` | `M`             |

Total pairing complexity is `O(E + C + M + L + R + P log P + K)` time and
`O(E + C + M)` space for the snapshotted inputs and shared membership index.

## Verification

`packages/evaluation/test/paired-quality-membership.test.ts` checks:

- Exact equality against a small independent nested-join reference oracle across
  five deterministic shuffles of multi-run fixtures covering replayed receipts,
  unmapped cases, differing heads, ambiguous duplicate run membership, missing
  sides, repository normalization, and `null` denominators.
- Linear traversal growth using deterministic array-read counters when the PR
  roster grows 4x (exact 4x mapping reads instead of quadratic growth).
- Input stability when the caller's `mappings` array returns altered entries
  after the first pass.
