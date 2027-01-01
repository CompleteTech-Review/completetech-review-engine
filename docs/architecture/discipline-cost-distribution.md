# Per-discipline cost per PR distribution

`disciplineCostDistribution` in
`packages/evaluation/src/discipline-cost-distribution.ts` is a private offline
evaluation helper that extends `disciplineCostByPr` with a per-review integer
cost frequency table and tied maxima. Two presets with identical mean cost per
PR (`costPerPr.averageActualMicros`) and different expensive reviews can
therefore be distinguished within each discipline and versioned configuration.

## Input contract

The helper accepts `DisciplineCostDistributionInput` (identical to
`DisciplineCostByPrInput`):

- `corpus`: trusted corpus identity (`id`, `revision`, 64-hex `digest`).
- `assignments`: 1 to 32 trusted `(caseId, discipline)` assignments with unique
  case IDs.
- `runs`: up to 10,000 recorded-reference `{ receipt, configuration }` pairs
  from one tenant.
- `mappings`: up to 320,000 caller-supplied `EvaluationCasePullRequestMapping`
  records linking `(evaluationRunId, caseId)` to `(repository, pullRequestNumber,
preset)`.
- `observations`: up to 320,000 caller-supplied `EvaluationCaseCostObservation`
  records supplying `reviewRunId`, `completedAt`, non-negative integer
  `actualMicros`, and optional `committedMicros` and `reservedMicros`.

Before running any report logic, `disciplineCostDistribution` captures a plain,
bounded snapshot of `corpus`, `assignments`, `runs`, `mappings`, and
`observations` once using own enumerable data descriptors and per-entry
`evaluationDocumentDigest` validation. Proxies, getters, sparse arrays, extra
own properties, symbol keys, and inherited custom iterators are rejected or
bypassed so `disciplineCostByPr` and the distribution pass always read the exact
same validated data.

All receipt, corpus-digest, assignment, replay-deduplication, mapping, and
observation checks are delegated to `disciplineCostByPr` (and through it
`disciplineReceipts` and `baselineCostEvidenceReport`). Conflicting receipts,
duplicate or conflicting assignments, duplicate or preset-mismatched mappings,
duplicate or conflicting observations, duplicate trimmed `reviewRunId` values,
mappings or observations on incomplete runs, and invalid cost numbers are
rejected.

## Grouping, distribution and reconciliation

- **Outer group**: observations are grouped by `(corpus.id, corpus.revision,
corpus.digest, agent, agentVersion, preset, presetVersion, model,
modelVersion, discipline)`, matching `disciplineCostByPr` one-to-one. Runs with
  different timeout settings under the same versioned tuple pool into the same
  group with their digests recorded in `configurationDigests`.
- **Per-review bucket**: within each complete group, completed case observations
  are grouped by `(evaluationRunId, repository.trim().toLowerCase(),
pullRequestNumber)`. Multiple cases assigned to the same discipline on the
  same PR in the same run sum their integer `actualMicros` into one review row.
  The same PR number in different repositories remains distinct. The same
  `(repository, pullRequestNumber)` across multiple evaluation runs produces one
  review row per evaluation run.
- **Overlapping disciplines**: if a single repository PR has cases assigned to
  multiple disciplines, each discipline group includes only its own assigned
  cases' spend for that PR. Discipline rows are overlapping views and must not
  be summed as independent total spend.
- **Replay duplicates**: exact repeated receipts in `runs` (matching canonical
  content regardless of `replayed`) are deduplicated once and never
  double-counted.
- **Explicit zero costs**: fully measured `actualMicros: 0` reviews appear as
  `{ actualMicros: 0, reviews }` in `frequencies` (and as `maximum.actualMicros:
0` when all reviews cost `0`). `committedMicros` and `reservedMicros` never
  substitute for `actualMicros`.
- **Tied maxima**: `maximum.actualMicros` is computed iteratively without
  spread arguments, and `maximum.pullRequests` lists every review identity
  matching `maximum.actualMicros`, sorted deterministically by
  `(evaluationRunId, repository, pullRequestNumber)`.
- **Reconciliation and safe arithmetic**: every intermediate sum and frequency
  product (`actualMicros * reviews`) uses `Number.isSafeInteger` checks and
  rejects overflow. For every measured group, the helper verifies that:
  - summing `reviews` across `frequencies` equals `costDistribution.reviews`,
  - summing `actualMicros * reviews` across `frequencies` equals
    `costDistribution.totalActualMicros` and `costPerPr.totalActualMicros`,
  - `costDistribution.observedReviewRuns` equals `costPerPr.runs` and
    `costCoverage.observedCases`, and
  - `costDistribution.distinctPullRequests` equals `costPerPr.pullRequests`.
- **Incomplete measurement**: when any completed case in a group lacks a mapping
  or observation, or when only incomplete runs exist, `costDistribution` is
  `null` and `costDistributionStatus` is `'not_measured'`. Incomplete runs are
  preserved separately in `incompleteRuns` and excluded from measured totals.

## Limitations

- **Offline only**: performs no database, network, GitHub API, billing ledger,
  or model provider I/O.
- **No pricing or quality targets**: costs stay in integer ledger micros; no
  currency conversion, budget limit, or pass/fail quality threshold is defined.
- **Caller-trusted provenance**: the helper checks internal consistency and
  canonical digests only. It does not authenticate who produced receipts,
  assignments, PR mappings, or billing observations, nor does it enforce tenant
  isolation across inputs.
- **Private module**: `packages/evaluation/src/discipline-cost-distribution.ts`
  is not exported from `packages/evaluation/src/index.ts` and is not wired into
  live review pipelines or CLI commands.
- **Evidence level**: verified by synthetic offline unit tests in
  `packages/evaluation/test/discipline-cost-distribution.test.ts` through direct
  module imports. Live GitHub PR mapping accuracy, live billing reconciliation,
  and production M1 baseline numbers remain outside this module.
