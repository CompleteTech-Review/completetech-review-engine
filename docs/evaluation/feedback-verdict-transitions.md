# Feedback verdict transitions

`reportFeedbackVerdictTransitions(findings, signals, boundaries)` in
`packages/evaluation/src/feedback-verdict-transitions.ts` reports which findings
changed each agent's precision counts between two distinct RFC 3339 observation
boundaries. It is internal to `@ctr/evaluation` and is not exported from the
package entry point.

## Input assumptions

- **Fixed trusted cohort:** the caller supplies `findings` representing the
  same cohort at both boundaries. There are no publication timestamps, so this
  function does not infer which findings existed at either instant.
- **Trusted attribution:** `findingId`, `reviewRunId` and `agentId` are treated
  as trusted caller inputs; the function validates their schema and run match
  but does not authenticate them. Any extra fields such as `modelProvenance`
  are ignored so results remain grouped strictly by `agentId`.
- **Two distinct boundaries:** `boundaries` must contain exactly two valid
  RFC 3339 timestamps representing distinct instants. They may be passed in
  either order; the report sorts them chronologically and returns canonical UTC
  strings as `previousAsOf` and `currentAsOf`.
- **Complete signal validation:** every supplied signal is validated before
  scoring, including signals after `currentAsOf`. Unknown findings, mismatched
  `reviewRunId`, malformed fields, duplicate findings, oversized inputs
  (over 100,000 findings or signals) and `idempotency_conflict` fail closed.

## Semantics

The function delegates both boundary snapshots to
[`scoreFeedbackPrecisionSeries`](feedback-precision-series.md) (with no run
metadata and stripped provenance) and then partitions validated signals once by
`findingId` so each finding is evaluated against only its own signals via
`scoreFeedbackPrecision`. It does not scan the entire signal list per finding.

This preserves all existing scorer rules:

- Only `user` signals produce verdicts; `github_app` and `system` actors and
  neutral `override` signals are ignored.
- Webhook redeliveries (`github_review_thread`, `github_review`) use their
  earliest receipt time visible at each boundary.
- `reopen` withdraws only the thread-resolution (`resolve`) verdict; an
  earlier reaction, applied suggestion or dismissal still counts, and an
  unbacked `resolve` followed by `reopen` moves the finding back to
  `undetermined`.
- Equal instants break ties deterministically by `idempotencyKey`.

## Output

Agents are sorted by `agentId`. Each entry includes frozen `previous` and
`current` totals (`findings`, `accepted`, `rejected`, `undetermined`,
`precision`) matching `scoreFeedbackPrecisionSeries`, plus non-empty
`transitions` sorted by `from` then `to` (including moves back to
`undetermined`). Each transition lists sorted `findingIds` in UTF-16 code-unit
order. Applying the transition counts to `previous` reconciles exactly to
`current`.

## Scope

This is an offline computation. It does not select alert thresholds, publish
feedback or store feedback records.
