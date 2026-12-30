# PipelineGuard baseline corpus v1

The fictional heads under `fixtures/evaluation/pipeline-guard-baseline-v1/` use
literal SARIF report bytes pinned to actionlint 1.7.7, zizmor 1.12.1 and hadolint
2.12.0. Cases cover seeded and corrected workflow revisions, a seeded Dockerfile,
and a mixed revision where a zizmor execution failure remains visible beside
successful actionlint and hadolint reports. The test calls the real
`runPipelinePackReports` helper with stubbed execution and ingestion ports; the
ingestion stand-in calls `normalizeSarif`. No tool binary or workflow is run.

Finding labels are independently specified by tool, rule, path, line and changed
line attribution. Each observation consumes at most one label. The corpus test
also requires each named case, checks failed tool outcomes separately from finding
labels, and perturbs a label to prove the exact matcher rejects it.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/pipeline-guard-baseline-corpus.test.ts --maxWorkers=1
```

Measured findings: 5 true positives, 0 extras and 0 misses; precision 1.00 and
recall 1.00. The mixed case has one visible `zizmor` `execution_failed` outcome
and two usable sibling tool reports.

This is a small deterministic regression corpus for report handling and changed
line attribution. It does not estimate real-world precision or recall, run the
tools, test live workflow behavior, evaluate specialist model judgments, or
establish a quality floor. The companion evaluation repository and owner decisions
on a per-agent floor and regression gate remain open. Production code, CI policy
and quality floors are unchanged.
