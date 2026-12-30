# TestPilot final-attempt synthetic corpus v1

The synthetic corpus at
`fixtures/evaluation/testpilot-final-attempt-corpus-v1/corpus.json` exercises the
real `projectTestPilotRetryOutcomes` projector when the same test changes outcome
across retries in two suites sharing test names. Expected promotion labels and
incomplete-history expectations are authored independently from the inputs.

Complete cases cover:

- `confirmed-failure-shared-suites`: shuffled attempts from two suites sharing
  `checkout-retry`; `suite-a` ends failed after an earlier pass and promotes
  `finding-confirmed-retry` to `test_reproduced`, while `suite-b` ends passed
  after an earlier failure and does not promote `finding-suite-b-recovered`.
- `failure-then-pass-shared-suites`: shuffled attempts from two suites sharing
  `token-refresh`; both end passed, so no finding promotes.
- `skipped-final-attempt`: `suite-a` fails attempt 1 and skips final attempt 2;
  no finding promotes.
- `coverage-context-only`: `suite-a` supplies `coverage` context with outcome
  `failed` alongside a passing `suite-b` test run; context evidence does not
  promote.
- `clean-run`: two suites sharing `invoice-total` both pass with no promotion.

Incomplete histories are stored under `incompleteCases` and checked separately so
missing observations cannot count as a correct negative:

- `incomplete-missing-final-attempt` (missing attempt 2 of 2)
- `incomplete-missing-earlier-attempt` (missing attempt 1 of 2)
- `incomplete-inconsistent-final-marker` (disagreeing `finalAttemptId` markers)

## Run locally

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/review exec vitest run test/testpilot-final-attempt-corpus.test.ts --maxWorkers=1
```

## Scoring and synthetic scope

Complete-case promotions are matched one to one by
`(caseId, findingId, resultingLevel)`. Unmatched actual promotions are false
positives (extras), unmatched expected labels are false negatives (misses), and
precision and recall are `TP / (TP + FP)` and `TP / (TP + FN)`. On the current
corpus, complete cases score `TP 1, FP 0, FN 0, precision 1, recall 1`, and the
same score holds when all attempt arrays are reversed. The three incomplete
histories are rejected separately with their expected `TypeError` messages.
Altering the expected `resultingLevel` label to `runtime_verified` yields
`TP 0, FP 1, FN 1, precision 0, recall 0`, verifying that the scorer detects both
a miss and an extra. Duplicate observations are scored one to one, and missing,
duplicate, or unexpected case IDs fail validation.

This corpus is synthetic and exercises only the local retry-outcome projector on
five complete cases and three incomplete histories. Production code, external
datasets (`completetech-review-evals`), and release or CI evaluation thresholds
remain unchanged. It does not establish a specialist quality estimate, live CI
behavior, or an owner-approved evaluation floor.
