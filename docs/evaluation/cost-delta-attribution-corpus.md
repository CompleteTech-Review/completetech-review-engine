# CostWise cost delta attribution corpus v1

This offline corpus evaluates `splitTokenEstimateAttribution` with synthetic, versioned token counts and input/output rates. It makes no pricing, billing, provider, or network calls. Expected effect labels are authored in the corpus and are compared with the real implementation's output.

## Replay and scoring

Run the focused test with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/cost-delta-attribution-corpus.test.ts --maxWorkers=1
```

Each nonzero effect is represented by its item ID, increase/decrease direction, input/output volume/rate component, and reduced signed numerator/denominator. A predicted effect matches one expected label only when all fields match exactly; each expected label can be consumed once. Extra predictions are false positives, unmatched labels are misses, and precision/recall are computed over all labeled cases. Clean cases have no expected effects, so their false positive count is reported separately.

The test also checks conservation independently: it adds the reported volume and rate effects exactly, then computes the old endpoint estimate and new endpoint estimate directly from the fixture counts and rates with `BigInt` fractions. Both must equal the reported component total, and the input/output totals must equal the combined delta. No floating point tolerance is used.

## Cases and hand calculations

| Case                                    | Expected effects                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opposing-effects-zero-net`             | Input volume `+4`; input rate `-4`; net `0`. At old rate `2`, counts move from `2` to `4`: volume is `(4−2)×2=+4`; repricing the new count from rate `2` to `1` is `4×(1−2)=−4`.                  |
| `revision-switch-identical-rates-clean` | None. Both revisions have input rate `3/10` and output rate `5/10`, with unchanged counts, so both volume and rate effects are zero.                                                              |
| `volume-only-change`                    | Input volume `+4`: `(5−3)×2=+4`. Rate is unchanged, so rate attribution is zero.                                                                                                                  |
| `same-model-distinct-revisions`         | Input volume `−2`; input rate `+6`; net `+4`. The old rate is `2`, so `(2−3)×2=−2`; then `2×(5−2)=+6` using the new revision's rate.                                                              |
| `above-safe-integer-volume`             | Input volume `+1/3`: one additional token at `1/3` minor unit per token. The starting count `9007199254740993` is greater than `Number.MAX_SAFE_INTEGER`; the exact difference remains one token. |

## Limitations

These cases establish exact arithmetic and scorer behavior for the included synthetic inputs only. They do not measure real CostWise findings, model quality, billing accuracy, or live price provenance. Issue #583's external evaluation harness and owner-approved quality floor remain open; this corpus does not set or change that floor or its regression gate. It also does not exercise missing prices or incompatible currencies, which are covered by the existing split unit tests.
