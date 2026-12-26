# PerfLens manifest example

This passive example illustrates the published [manifest schema](../../schemas/agent-manifest.v1.schema.json) for issue #813. It is not the original specification, a registered manifest, or a runtime configuration.

The path, language, change signal, severity mappings, budget, preset, workflow and referenced rubrics are illustrative assumptions, not approved values. Tier placement of enhanced evidence is illustrative: the issue names these tools but does not assign each to tier 1 or 2. The references do not establish that those definitions exist.

The issue describes fusion eligibility on low-risk diffs unless mandatory for the change. The schema's boolean cannot express that condition; `true` here illustrates the field only and does not implement or authorize that rule. Versioning this example does not register it. The [conformance harness](agent-manifest-conformance.md) in CI already checks the canonical PerfLens declaration against the published schema and runtime parser. Comparison with the original §6 and §6A depends on recovering the source under #236.

```json
{
  "schemaVersion": 1,
  "key": "perflens-example",
  "name": "PerfLens illustrative example",
  "version": "1.0.0",
  "scope": "Illustrative performance and resource optimization review.",
  "disciplines": ["performance"],
  "applicability": {
    "paths": ["src/**"],
    "languages": ["typescript"],
    "changeSignals": ["data-access-change"]
  },
  "evidenceByTier": {
    "0": ["complexity-review", "data-access-pattern-review"],
    "1": ["k6", "lighthouse-ci"],
    "2": ["hyperfine", "criterion-rs", "jmh", "profilers"]
  },
  "rubricRef": {
    "key": "perflens-review-example",
    "version": "1.0.0"
  },
  "interviewRubricRef": {
    "key": "perflens-interview-example",
    "version": "1.0.0"
  },
  "severityMap": {
    "performance/inefficient-access": "medium",
    "performance/resource-use": "high"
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
