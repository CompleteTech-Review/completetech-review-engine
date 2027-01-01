# PipelineGuard pipeline pack outcome corpus v1

This versioned corpus exercises `runPipelinePackReports` with injected execution and
ingestion ports. Every report is synthetic SARIF; no scanner is downloaded or run,
and the corpus does not update an external evaluation set or change a release floor.
The labels independently identify each normalized finding by tool, tool version,
artifact binding, rule, repository path, line, and normalized severity.

The clean and defective reports are paired in one replay. Additional cases cover a
SARIF driver version that disagrees with trusted provenance, a missing sibling
execution report, and an ingestion rejection. The evaluator checks successful
receipts and `static_tool` provenance independently from each tool's success or
failure status. A failed report contributes no findings and is never counted as a
clean observation; successful siblings remain available in partial outcomes.

The focused Vitest test computes exact one-to-one precision and recall over all
normalized finding labels. It also asserts expected status for every selected tool,
so an absent report cannot silently yield a clean result. Reproduce locally with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/pipeline-pack-outcome-corpus.test.ts --maxWorkers=1
```

All tool output, tool versions, revisions, bindings, and findings in this corpus are
synthetic. This replay verifies the offline adapter and evaluator contract only; it
does not measure real scanner quality or establish a per-agent evaluation floor.
