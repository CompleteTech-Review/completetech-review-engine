# Offline handler precedence corpus v1

`fixtures/evaluation/handler-precedence-corpus-v1/corpus.json` contains eight
synthetic, caller-normalized revision pairs for evaluating
`compareRetryErrorHandlerShadowing` against independently authored literal
labels. Each operation defines an independent finite-code-set first-match table
with explicit source coordinates bound to its revision.

The corpus covers:

- `broad-ahead-of-narrow` (defect): a broad terminal rule moved ahead of a
  narrow retry rule, fully shadowing it and changing `E_TIMEOUT` from `retry`
  to `terminal`.
- `joint-consumers-full-shadow` (defect): two earlier retry rules jointly
  consuming the full match set of a later wide retry rule while keeping the
  retry outcome unchanged.
- `partially-shadowed-handler` (defect): an earlier rule capturing `E_CONFLICT`
  from a later rule while leaving `E_TIMEOUT` reachable.
- `unchanged-overlap` (clean): overlapping handlers in the same order across
  revisions, producing zero diagnostics.
- `default-moved-earlier` (defect): a terminal default branch moved ahead of a
  specific retry handler, fully shadowing it and changing `E_TIMEOUT` to
  `terminal`.
- `repaired-ordering` (repair): restoring `narrow-timeout` ahead of
  `broad-transient` restores retry handling for `E_TIMEOUT`; the comparator
  still reports the order-driven partial shadowing of `broad-transient` because
  it evaluates structural precedence changes without intent labels.
- `replacement-retaining-retry-outcome` (clean): replacing a retry handler
  with another retry handler for the same code emits only
  `effective-handler-changed` and never `effective-outcome-changed`.
- `multi-operation-isolation` (defect): shadowing in `orders.read` does not
  leak into unchanged overlapping handlers in `orders.write` sharing the same
  error codes.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/handler-precedence-corpus.test.ts --maxWorkers=1
```

Local measurements match diagnostics one to one by `code`, `operationId`,
`handlerId`, `errorCode`, `consumedBy`, source coordinates, and `evidenceLevel`,
and score the four diagnostic kinds separately:

| Diagnostic kind              | True positives | Extras | Misses | Precision | Recall |
| ---------------------------- | -------------- | ------ | ------ | --------- | ------ |
| `handler-partially-shadowed` | 2              | 0      | 0      | 1         | 1      |
| `handler-fully-shadowed`     | 4              | 0      | 0      | 1         | 1      |
| `effective-handler-changed`  | 5              | 0      | 0      | 1         | 1      |
| `effective-outcome-changed`  | 4              | 0      | 0      | 1         | 1      |
| All diagnostics combined     | 15             | 0      | 0      | 1         | 1      |

The test suite also checks that:

- inputs are not mutated during comparison,
- a synthetic prediction claiming `effective-outcome-changed` for
  `replacement-retaining-retry-outcome` scores 0 true positives, 1 extra, and
  1 miss (precision 0, recall 0), and
- reversing `operations` on `multi-operation-isolation` preserves the exact
  diagnostics and score.

This corpus is strictly synthetic and offline. It does not contact external
services, modify production code, or establish a release floor or CI regression
gate.
