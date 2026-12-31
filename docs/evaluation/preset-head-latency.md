# Preset head latency breakdown

`presetHeadLatency` in `packages/evaluation/src/preset-head-latency.ts` is a private
offline helper that adds a reviewed-head latency breakdown within each mapped pull
request alongside `reviewLatencyByPullRequest`. It is not exported from
`@ctr/evaluation`.

## Semantics

- **Validation reuse.** All input validation (`receipts`, `admissions`,
  `publications`, `asOfMs`, `deadlineMs`, and `mappings`) is delegated to
  `reviewLatencyByPullRequest`, which in turn validates through
  `firstReviewPresetEvidence` and `groupedReceiptReport`. Canonical plain-data,
  dense-array, mapping uniqueness, preset match, admission binding, and
  publication consistency checks are preserved unchanged.
- **Preserved overall results.** All fields returned by `reviewLatencyByPullRequest`
  remain unchanged, including `groups[i].firstReview`, `missingAdmissionCount`,
  `timeToFirstReview` (`null`), `timeToFirstReviewStatus` (`'not_measured'`),
  `unresolvedMappingCount`, `unresolvedMappings`, and each PR summary's
  `caseCount`, `observedCases`, `pending`, `failed`, `late`,
  `missingAdmissionCount`, and `earliestVerifiedReview`.
- **Head-level grouping.** Within each pinned `(corpusDigest, agent, agentVersion,
preset, presetVersion, model, modelVersion)` group and mapped `(repository,
pullRequestNumber)`, completed case evidence is grouped by exact `headDigest`.
  Results are sorted deterministically by `headDigest`.
- **Per-head earliest eligible publication.** Each head retains its own earliest
  verified publication paired strictly with its own matching `(runId, caseId,
corpusDigest, configurationDigest, headDigest)` admission, requiring
  `publishedAtMs >= admittedAtMs` and `publishedAtMs <= asOfMs`. Repeated receipts
  are deduplicated deterministically so input order does not change results. When
  an older head publishes after a newer head on the same PR, the PR-level summary
  keeps only the earliest publication across heads while `headLatency` retains each
  head with its own admission timestamp, publication timestamp, `durationMs`, and
  `late` flag.
- **Unavailable observations and deadlines.** Heads without an eligible publication
  by `asOfMs` report `earliestVerifiedReview: null` without inventing durations
  from execution `elapsedMs`. Pending and failed admitted cases are counted
  separately; an unobserved case is counted as `late` when
  `asOfMs - admittedAtMs > deadlineMs`. Mapped completed cases with no admission
  are counted under that head's `missingAdmissionCount`.

## Denominator differences

| Level               | Report field                                     | Denominator                                                                                                                 | Earliest review scope                                                             |
| ------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Case (preset group) | `groups[i].firstReview`                          | Admitted cases in `(corpusDigest, configuration)`, including unmapped cases (`sampleCount`)                                 | One observation per admitted case (`durationsMs`)                                 |
| Pull request        | `groups[i].pullRequestLatency[j]`                | Admitted mapped completed cases in `(corpusDigest, configuration, repository, pullRequestNumber)` (`caseCount`)             | Earliest eligible publication across all heads on that PR                         |
| Reviewed head       | `groups[i].pullRequestLatency[j].headLatency[k]` | Admitted mapped completed cases in `(corpusDigest, configuration, repository, pullRequestNumber, headDigest)` (`caseCount`) | Earliest eligible publication on that specific head paired with its own admission |

At every level:

- `missingAdmissionCount` is tracked separately and excluded from `sampleCount` /
  `caseCount`, `observedCases`, `pending`, `failed`, and `late`.
- `unresolvedMappings` are admitted cases without a PR mapping; they appear in
  the group's `firstReview.sampleCount` and `unresolvedMappingCount` but are
  excluded from both PR-level and head-level denominators.

## Trust assumptions and limits

- All inputs are caller-supplied, offline, and isolated to a single tenant. This
  helper performs no I/O, authentication, database queries, or provider calls.
- Offline head-level breakdowns do not estimate latency from replay execution
  time, change package exports, establish SLOs, or prove live GitHub delivery.
