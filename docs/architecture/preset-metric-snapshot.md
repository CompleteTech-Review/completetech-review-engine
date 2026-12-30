# Evaluation snapshot for combined preset metrics

`combinedPresetMetricsReport` in `packages/evaluation/src/combined-preset-metrics.ts`
captures a single validated plain-data snapshot of `input.evaluations` before calling
either `baselineCostEvidenceReport` or `firstReviewPresetEvidence`.

Previously, the function read `input.evaluations` separately for each pass and only
checked that the resulting group identities and `configurationDigests` matched. If a
caller changed `input.evaluations` or mutated nested receipt data between the two
passes, quality and cost metrics could be computed from different runs or cases than
first-review metrics while still sharing identical corpus and configuration pins.

The snapshot validates that:

- `input` is a non-array, non-proxy object with an enumerable data property for
  `evaluations` (rejecting accessors/getters on `input.evaluations`);
- `evaluations` is a dense, non-proxy array with at most 10,000 entries and no extra
  named, non-enumerable, symbol, or accessor properties;
- each evaluation entry passes `evaluationDocumentDigest` (rejecting proxies,
  accessors, `toJSON` hooks, symbol/non-enumerable keys, non-plain prototypes,
  non-JSON or unsafe numeric values, and oversized documents) before being cloned with
  `JSON.parse(JSON.stringify(...))`.

Both `baselineCostEvidenceReport` and `firstReviewPresetEvidence` then run against that
single detached snapshot, while preserving existing group-identity and
configuration-digest checks. Scoring formulas, latency coverage fields, external report
shapes, and policy thresholds are unchanged.

This offline helper does not verify external observation authenticity, live GitHub
publication, durable storage, or tenant isolation; callers remain responsible for
supplying trusted, same-tenant inputs.
