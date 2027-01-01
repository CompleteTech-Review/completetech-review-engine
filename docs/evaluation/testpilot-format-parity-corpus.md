# TestPilot LCOV and Cobertura format parity corpus

`packages/evidence/test/fixtures/testpilot-format-parity/` contains paired synthetic LCOV and Cobertura XML per-test coverage inputs (`test-alpha` and `test-beta`) and independently authored expected labels (`labels.json`) describing the same changed files at a single synthetic head.

The focused suite in `packages/evidence/test/testpilot-format-parity-corpus.test.ts` calls `buildTestpilotLineMap` on both formats and verifies exact equality against `labels.json` and against each other (including reversed input order). It covers:

- Exact file paths (`src/billing/discount.ts`, `src/billing/invoice.ts`, `src/billing/untracked.ts`)
- Overlapping test execution (`src/billing/discount.ts` line 11 owned by `test-alpha` and `test-beta`)
- Adjacent intervals with different owners (`src/billing/discount.ts` line 13 owned by `test-alpha` and line 14 owned by `test-beta`)
- Zero-hit uncovered lines (`src/billing/discount.ts` line 12 in both reports, plus per-test zero-hit lines)
- Changed lines outside instrumentation (`src/billing/discount.ts` line 15 in both reports, line 10 in `test-beta`)
- Omitted files (`src/billing/invoice.ts` omitted from `test-alpha`; `src/billing/untracked.ts` omitted from both reports)
- Attribution sensitivity: swapping lines 13 and 14 between `test-alpha` and `test-beta` leaves `summary.changedLines`, `summary.coveredLines`, per-file covered interval counts, and per-report line totals unchanged, yet fails exact comparison against the labels and the unswapped paired format
- Binding verification: a report carrying a mismatched head SHA is rejected with `TestpilotBindingMismatchError` for both LCOV and Cobertura XML inputs

## Focused offline command

```bash
pnpm --filter @ctr/evidence exec vitest run test/testpilot-format-parity-corpus.test.ts --maxWorkers=1
```

## Scope and limits

These fixtures and results are purely synthetic, local, and contextual. They exercise `buildTestpilotLineMap` offline with caller-supplied bindings and provenance. They do not assert that CI or real tests executed, do not validate live GitHub check runs or trusted report provenance, do not establish real-world coverage completeness, and do not record an authoritative per-agent evaluation floor or regression gate.
