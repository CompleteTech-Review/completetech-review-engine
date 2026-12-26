# JourneyWise offline review evidence

This synthetic usability scenario supports CTR-E15-F05 and traces to
CTR-REQ-002, CTR-REQ-024, and CTR-REQ-043. [Issue #211](https://github.com/CompleteTech-Review/completetech-review-engine/issues/211)

The seed fixture changes the failure message in a synthetic `src/draft-save.ts`.
The message tells authors that their draft could not be saved and omits a recovery
step. `runMockReview` uses `FixtureReviewGateway` and a `MockProviderAdapter`
with a scripted response for the exact prompt. `composeConsolidatedReview`
renders the result against the synthetic head with `mock-reviewer` attribution.

The summary-only section contains this row.

| Severity | Evidence       | File                | Finding                                                     |
| -------- | -------------- | ------------------- | ----------------------------------------------------------- |
| medium   | model_inferred | src/draft-save.ts:1 | Tell authors to select Save draft again after a failed save |

The finding stays in verification. The payload plans a nonblocking `COMMENT`
with zero inline comments and zero GitHub writes. The control fixture includes
retry guidance and its scripted response returns zero findings.

## Run locally

From the repository root with dependencies installed, run

```sh
pnpm --filter @ctr/review^... build
pnpm --filter @ctr/review test test/journey-wise-offline.test.ts
```

The versioned [JourneyWise manifest](../../schemas/specialists/agent-journey-wise.v1.json)
and registered [Tech Writer interview rubric](../../packages/core/src/interview-rubrics/journey-wise.ts)
are already present.

## Evidence still needed

The scripted cases verify evidence handling and card rendering. Acceptance under
#493–#498 still needs an executable review rubric, Tier 0 tool coverage or a
model-only declaration, head-bound customer CI from Playwright journeys,
screenshots or traces, and a measured precision and recall floor.
