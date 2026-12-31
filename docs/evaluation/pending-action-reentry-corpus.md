# JourneyWise pending action reentry corpus v1

The [five synthetic cases](../../fixtures/evaluation/pending-action-reentry-corpus-v1/corpus.json)
pair base and head pending states with retained controls on head. A progress
indicator remains visible in each pair. The expected observations were
hand-labeled before replay. Each previously disabled control that becomes usable
while pending earns a separate label.

| Case                    | Expected change                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------------------- |
| `submit-only`           | Checkout payment enables submit. Retry stays disabled, as do the same controls on renewal payment.    |
| `retry-only`            | Booking enables retry during reservation. Submit and both controls on the payment step stay disabled. |
| `both-actions`          | Checkout payment enables submit and retry at distinct source lines.                                   |
| `protection-restored`   | The follow-up disables both controls again. No observation.                                           |
| `retry-already-enabled` | Booking allowed retry in both revisions. No observation.                                              |

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/pending-action-reentry-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The suite calls [`compareJourneyPendingRepeatActions`](../architecture/journey-pending-repeat-actions.md)
and requires a complete `model_inferred` result with no diagnostics for every case.
Each observation consumes one matching label by case, flow, step, action and code.
The source path and line, head loading and progress signals, `model_inferred`
evidence and `duplicateSubmissionConfirmed: false` must also match exactly.

The local replay matched all four observations with no extras or misses. Precision
(matches / observations) and recall (matches / labels) were both 4/4. Changing
only the case, flow, step or action on the checkout submit observation produced
three matches, one false positive and one miss in each trial. Replacing retry with
a duplicate submit in `both-actions` had the same effect. Both scores fell to 3/4.

These complete, normalized inventories test the offline comparator only. They
cannot verify extraction, browser behavior or an actual duplicate submission.
The external evaluation corpus, full JourneyWise harness measurement, owner-set
quality floor and regression gate remain open under #498.
