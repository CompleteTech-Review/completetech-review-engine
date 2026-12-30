# ShipReady summary replay

Refs #228, #436; `CTR-E12-F06-T03`, `CTR-E12-F06-T05`. This document describes
[shipready-summary-replay.test.ts](../../packages/evaluation/test/shipready-summary-replay.test.ts),
which verifies that `createShipReadySummary` faithfully renders policy decisions
across the committed [readiness policy corpus](../../fixtures/evaluation/readiness-policy-v1.json).

The corpus and policy remain untouched. See [readiness-policy.md](readiness-policy.md)
for the underlying policy replay contract.

## What is checked

- **Corpus replay parity:** Loads `fixtures/evaluation/readiness-policy-v1.json`
  with `loadReadinessCorpus`, builds matching synthetic inputs without reading
  `expected` labels, runs `computeAgentDecision`, `deriveWorkflowState` and
  `createShipReadySummary`, and compares `state`, `blocking` and `requiresHuman`
  against both the literal corpus expectations and `evaluateReadinessCorpus`.
- **Coverage, blockers and incomplete work:** Compares `coverage`, `blockers`,
  `incomplete` and `narrative` fragments against independently authored literal
  expectations for all ten cases across the five classes (`pass`, `advisory`,
  `block`, `inconclusive`, `fail_closed`).
- **Failed required work visibility:** Exercises a combined case with a failed
  required specialist, missing required specialist, failed required tool, missing
  required tool, skipped optional specialist and blocking finding so that even
  when narrative precedence picks one reason, all remaining blockers, incomplete
  work and coverage entries stay visible.
- **Model-only evidence rule:** Confirms that a `model_inferred` blocker-severity
  finding remains non-blocking (`approved_with_notes`) under both the default
  policy and a relaxed `minimumEvidenceLevel: 'model_inferred'` policy.
- **Sanitization and immutability:** Confirms unsafe diagnostic text (HTML tags,
  `@person` mentions, newlines and code fences) is sanitized in the rendered
  output, every summary validates against `ShipReadySummarySchema`, and rendering
  leaves `{ decision, workflow }` unchanged.

## Consensus mapping note

`deriveWorkflowState` consumes `decision.voteSummary` rather than
`consensusSignals` directly. To mirror the existing replay's sticky
`inconclusive` handling (`runMockReview`), the test maps `accepted` signals to
`agree` and `inconclusive` signals to `disagree` votes. Both paths produce
`state: 'disputed'`, `blocking: true` and `requiresHuman: true`.

## Scope and evidence limits

This test provides **narrative and coverage presentation evidence only**. It does
not exercise a live provider, real pull requests, a ShipReady manifest, or
end-to-end GitHub publication. **Model quality floors remain unmeasured**
(`modelQuality: { status: 'not_measured', precision: null, recall: null }`).
