# Illustrative ModelGuard manifest

Refs #574 (CTR-E15-F22-T01) and #790 (manifest conformance dependency).
This passive example illustrates the published [v1 schema](../../schemas/agent-manifest.v1.schema.json); it is neither the current [ModelGuard declaration](../../schemas/specialists/agent-model-guard.v1.json) nor a recovered copy of Spec v1.2 §6A. The original specification is unavailable. Schema validity alone does not establish conformance, resolve references, or provide evidence of execution.

```json
{
  "schemaVersion": 1,
  "key": "modelguard",
  "name": "ModelGuard",
  "version": "0.1.0",
  "scope": "Review AI and ML integration metadata and output shapes",
  "disciplines": ["ai-ml-integration"],
  "applicability": {
    "paths": ["examples/model/**"],
    "languages": ["typescript"],
    "changeSignals": ["output-schema-change"]
  },
  "evidenceByTier": {
    "0": ["template-diff-review", "output-schema-check", "token-cost-estimate"],
    "1": [],
    "2": []
  },
  "rubricRef": { "key": "modelguard-rubric-example", "version": "0.1.0" },
  "interviewRubricRef": { "key": "modelguard-interview-example", "version": "0.1.0" },
  "severityMap": { "output-shape-mismatch": "medium" },
  "budgetWeight": 1,
  "budget": { "maxTurns": 1, "maxInputTokens": 1000, "maxOutputTokens": 500, "timeoutMs": 10000 },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "modelguard-preset-example", "version": "0.1.0" },
  "workflowRef": { "key": "modelguard-workflow-example", "version": "0.1.0" },
  "outputs": ["modelguard-findings-example"]
}
```

The path, language, signal, severity, numeric budgets, weight, version, and reference keys are illustrative assumptions, not prescribed values or resolved definitions. The baseline identifiers only label the issue's template-diff review, output-schema checks and token-cost estimate; they do not perform those checks. The issue also mentions enhanced customer-CI evidence, but no enhanced integration is configured or represented here. Empty tier arrays do not assert that enhanced evidence is unnecessary.

The issue calls for fusion on low-risk diffs unless mandatory for the change. The schema's single eligibility boolean cannot express that condition; `true` illustrates eligibility only and does not authorize fusion in a particular run. Applicability identifiers do not demonstrate routing, and the output identifier does not define a finding schema. Registration, reference resolution, conditional fusion, evidence collection and the full issue acceptance remain separate work. See the [manifest contract](agent-manifest-contract.md) for the replacement schema's limitations.
