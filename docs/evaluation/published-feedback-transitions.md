# Published feedback transitions

`reportPublishedFeedbackTransitions(findings, signals, runPublications, findingPublications, boundaries)`
in `packages/evaluation/src/published-feedback-transitions.ts` separates newly
published findings from verdict changes on existing findings when explaining
per-agent precision between two distinct RFC 3339 boundaries. It is internal to
`@ctr/evaluation` and is not exported from the package entry point.

## Composition and semantics

- **Publication cohorts:** delegates validation and both endpoint snapshots to
  [`scoreFeedbackPrecisionPublicationCohorts`](feedback-publication-cohorts.md).
  A finding is eligible at a boundary only when both its run and the finding
  itself have been published at or before that instant (inclusive). Equivalent
  offset spellings and fractional-second precision compare identically.
- **Verdict transitions on existing findings:** partitions findings eligible at
  both boundaries and delegates their verdict-change breakdown to
  [`reportFeedbackVerdictTransitions`](feedback-verdict-transitions.md).
- **First appearances:** findings that become eligible after `previousAsOf` and
  on or before `currentAsOf` are reported separately in `firstAppearances`,
  grouped by current verdict (`accepted`, `rejected`, `undetermined`) with
  sorted `findingIds`.
- **Reconciliation:** for every agent, `previous` matches the cohort scorer at
  `previousAsOf` (or zero totals with `precision: null` when the agent had no
  eligible findings yet), `current` matches the cohort scorer at `currentAsOf`,
  and applying `transitions` plus `firstAppearances` to `previous` equals
  `current`.
- **Privacy and attribution:** only `findingId`, `reviewRunId` and `agentId`
  are retained from findings so extra provenance fields never split agent groups.
  Reasons and actor fields (`actorId`, `actorType`) are omitted from the report.
- **Existing rules preserved:** user-only verdicts, webhook redelivery earliest
  receipt handling, reversible `reopen`, neutral `override`, deterministic
  same-instant `idempotencyKey` tie-breaking, and all cohort scorer invalid-input
  errors are preserved without introducing new feedback polarity.

## Offline boundary

This is an offline evaluation calculation over caller-supplied, trusted
publication observations and feedback signals. It does not authenticate
publication history, fetch live GitHub events, connect live sources, select
alert thresholds, or persist feedback records. Live webhook wiring, trusted
event timing, persistence, and the owner decision on dismissed-review override
polarity remain open outside this helper.
