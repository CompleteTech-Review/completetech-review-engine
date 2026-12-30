# SpecTrace Scenario Outline Binding Corpus v1

Offline synthetic evaluation corpus for `analyzeGherkinExampleBindings` in
`@ctr/evidence`.

## Files

- `cases.json` — versioned fixture inputs (`outlines`, `authorizedTargets`,
  `inventoryComplete`) with no expected labels embedded.
- `expected.json` — independently authored expected labels kept separate from
  fixture inputs and computed results.
- Replay test: `packages/evidence/test/outline-binding-corpus.test.ts`.

## Case Inventory

| Case ID                                            | Kind               | Scored | What it checks                                                                                                     |
| -------------------------------------------------- | ------------------ | ------ | ------------------------------------------------------------------------------------------------------------------ |
| `overlapping-blocks-missing-header-and-ragged-row` | seeded defect      | yes    | Two `Examples` blocks with overlapping placeholders, repeated step references, a ragged row, and a missing header. |
| `overlapping-blocks-corrected-revision`            | corrected revision | yes    | Same outline after restoring the missing `tier` header and fixing the ragged row.                                  |
| `empty-examples-with-valid-sibling`                | seeded defect      | yes    | Empty `Examples` block beside a valid sibling block that still contributes trace coverage.                         |
| `clean-invoice-tax-outline`                        | clean change       | yes    | Independent clean outline with complete bindings.                                                                  |
| `clean-subscription-proration-outline`             | clean change       | yes    | Independent clean outline with two valid `Examples` blocks sharing placeholders.                                   |
| `ambiguous-target-resolution`                      | unscored           | no     | Valid outline whose target identifier appears from two distinct authorized sources (`ambiguous`).                  |

## Replay

Run the corpus test from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/outline-binding-corpus.test.ts --maxWorkers=1
```

## Scoring Semantics

- Case IDs in `cases.json` and `expected.json` must exactly match the required
  set with no missing or repeated IDs.
- Expected labels are scored against computed observations using one-to-one
  exact matching: each expected label matches at most one computed observation
  so duplicate outputs cannot inflate true positives.
- Precision, recall, and unscored case count are computed separately for target
  coverage statuses (`referenced` vs `uninstantiable`) and binding diagnostics,
  as well as combined.
- Ambiguous target cases are reported under `unscoredCases` and verified
  directly for `ambiguous` status without promoting them to `referenced`.
- Negative tests verify that missing/repeated case IDs are rejected, wrong
  labels reduce precision/recall, and duplicate computed observations count as
  false positives.

## Limitations

- These local results are synthetic offline unit evaluations of
  `analyzeGherkinExampleBindings`. They cannot establish an approved evaluation
  floor or change the external evaluation gate for SpecTrace (`#478`, `#413`,
  `#409`, `#475`, `#803`).
- All outputs remain capped at `model_inferred` trace coverage and do not imply
  that any scenario executed, passed, failed, or was verified in CI.
- The helper consumes caller-parsed outline structures rather than raw Gherkin
  feature files.
