# ScaleArchitect stress assertion cohort v1

`fixtures/evaluation/scale-threshold-cohort-corpus-v1/corpus.json` is a small synthetic, offline corpus for `assessScaleArchitectStressAssertions`. The cases use fictional scope identifiers and opaque evidence references. Three scenario-grid cases share the metric `http_req_duration` and threshold `p95-limit`; the first two contain the same number of failed assertions, with one verified failure moved from the finding's `scenario-alpha` to another scenario. Only the exact scenario association promotes the finding.

The cohort also includes a failed overall run whose assertion passed, an aborted measurement, a conflicting outcome among otherwise verified failures, an incomplete empty snapshot, and complete empty and passing controls. Availability is unknown only for an empty incomplete snapshot; an aborted observation still establishes that evidence is present even though it cannot promote a finding. Labels separately state availability (`known` or `unknown`), whether the finding is promoted, and the exact expected evidence references. The test scores promoted findings by case and finding identity and references by case, finding, and reference identity. It also swaps labels between cases to verify that a count-preserving identity mistake lowers precision and recall, and checks equivalent results under reversed case and observation order.

Run the focused test from the repository root:

```sh
pnpm --filter @ctr/review exec vitest run test/scale-threshold-cohort-corpus.test.ts --maxWorkers=1
```

This corpus is a deterministic synthetic regression check, not a quality estimate or a quality target. It does not run k6, generate real load, test customer workloads, or establish any production evaluation floor. Authenticated CI ingestion, independently attested associations and verification, current-head authority, and owner-set quality targets remain outside its scope.
