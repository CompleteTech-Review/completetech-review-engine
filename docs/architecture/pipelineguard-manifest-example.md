# PipelineGuard manifest example

This is passive, illustrative metadata for the replacement V1 manifest schema. It is not a registered specialist, an executable configuration, or a reconstruction of the original specification. Values and references are examples, not approved policy.

```json
{
  "schemaVersion": 1,
  "key": "pipelineguard-example",
  "name": "PipelineGuard example",
  "version": "1.0.0",
  "scope": "Illustrative CI/CD and deployment review metadata.",
  "disciplines": ["devops"],
  "applicability": {
    "paths": [".github/workflows/**", "Dockerfile", "deploy/**"],
    "languages": ["yaml", "dockerfile"],
    "changeSignals": ["workflow-change", "deployment-change"]
  },
  "evidenceByTier": {
    "0": ["actionlint", "zizmor", "hadolint", "actions-run-history"],
    "1": ["deployment-smoke-test"],
    "2": []
  },
  "rubricRef": {
    "key": "pipelineguard-rubric-example",
    "version": "1.0.0"
  },
  "interviewRubricRef": null,
  "severityMap": {
    "broken-workflow": "high",
    "unsafe-ci-pattern": "high",
    "nonreproducible-build": "medium"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": {
    "eligible": true,
    "attribution": "per-agent"
  },
  "defaultPreset": {
    "key": "balanced-example",
    "version": "1.0.0"
  },
  "workflowRef": {
    "key": "review-verify-example",
    "version": "1.0.0"
  },
  "outputs": ["findings"]
}
```

The paths, language identifiers, change signals, rule severities, budget, preset and references are assumptions for illustration. In particular, the schema accepts these strings but does not define path matching, signal detection, rule semantics, or resolve the referenced objects. The tool names are declarations only; they do not establish tool availability, execution, or evidence.

The example places the named baseline sources in tier 0 and illustrates enhanced deployment smoke evidence in tier 1; the enhanced tier assignment is an assumption, and an empty tier 2 does not establish its intended scope. Fusion eligibility is declared, but the schema does not express the issue's low-risk and mandatory-change conditions.

This example remains passive. The separate [canonical PipelineGuard 0.2.0 declaration](../../schemas/specialists/agent-pipeline-guard.v1.json) is part of the fixed inventory covered by the [registration guide](../operations/register-specialists.md). The existing [fusion eligibility check](../../packages/core/src/specialist-eligibility.ts) permits only low risk and delegates to [fusion isolation](../../packages/core/src/fusion-isolation.ts), which rejects mandatory members. An [offline CI evidence projection](pipeline-guard-ci-evidence.md) for a trusted snapshot exists, but no production adapter or runtime invokes it, so runtime integration and evidence mapping still require separate work.
