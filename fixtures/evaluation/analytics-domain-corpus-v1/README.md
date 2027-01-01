# Analytics Domain Corpus v1

Versioned synthetic fixtures for offline evaluation of JourneyWise retained analytics schema changes via `compareJourneyEventEnumLoss` in `@ctr/evidence`.

## Scope

- Covers retained event declarations only: removed string choices, multiple losses across similarly named events, primitive type changes, harmless addition/reordering/duplicates, and an unknown choice domain.
- Runtime emissions, funnel transition analysis, external evaluation repositories (`completetech-review-evals`), and release thresholds are outside this corpus.
- All event names, property names, and choice strings are synthetic placeholders.

## Labels

Each entry in `corpus.json` carries independently authored expectations:

- `outcome`:
  - `determinate`: comparison is expected to return `status: "complete"` and is included in precision and recall scoring.
  - `unknown`: a retained string property has no known finite choice domain (`choices` omitted), so comparison is expected to return `status: "inconclusive"` with a single `inconclusive` diagnostic. Unknown cases are reported separately and excluded from precision and recall.
- `expected`:
  - `status`: `"complete"` or `"inconclusive"`.
  - `evidenceLevel`: `"model_inferred"` for both the top-level result and every diagnostic.
  - `removedChoiceCount`: total count of distinct removed string choices across retained events.
  - `changedPrimitiveTypeCount`: total count of primitive type changes across retained events.
  - `diagnostics`: exact ordered list of expected diagnostic records (`removed-string-choices`, `changed-primitive-type`, or `inconclusive`) with event, property, counts/types, and `evidenceLevel`.

Serialized comparison results must never disclose any synthetic choice string from either `before` or `after`.

## Cases

| Case ID                                  | Outcome       | Expected diagnostics                                                                                                      |
| ---------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `lost-string-choice`                     | `determinate` | 1 `removed-string-choices` on `checkout_submitted.payment_method` (`removedChoiceCount: 1`)                               |
| `multiple-losses-similar-events`         | `determinate` | 2 `removed-string-choices` on `checkout_step_completed.channel` (`1`) and `checkout_step_entered.channel` (`2`)           |
| `primitive-type-change`                  | `determinate` | 1 `changed-primitive-type` on `checkout_receipt_viewed.receipt_total` (`number` -> `integer`)                             |
| `harmless-addition-reordering-duplicates` | `determinate` | None (`removedChoiceCount: 0`, `changedPrimitiveTypeCount: 0`)                                                           |
| `unknown-choice-domain`                  | `unknown`     | 1 `inconclusive` (`removedChoiceCount: 0`, `changedPrimitiveTypeCount: 0`)                                                |

## Running Locally

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/analytics-domain-corpus.test.ts
```

The test replays `corpus.json` through `compareJourneyEventEnumLoss`, verifies exact results, `model_inferred` evidence attribution, choice-string redaction, determinate precision/recall, separate reporting of unknown cases, and that either a missed positive or a spurious diagnostic fails the evaluation check.
