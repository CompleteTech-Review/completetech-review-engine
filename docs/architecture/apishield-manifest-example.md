# APIShield manifest illustration

Refs #507 (`CTR-E15-F08-T01`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

This passive example illustrates the published [v1 manifest schema](../../schemas/agent-manifest.v1.schema.json). It is an engineering illustration, not a recovered Product Spec v1.2 §6A manifest or a registered specialist. The original section is unavailable; see the [replacement contract](agent-manifest-contract.md). Issue #507 names backend engineering and API design, applicability dimensions, baseline Spectral and OpenAPI diff evidence, enhanced Schemathesis, Pact and Newman evidence, and fusion eligibility on low-risk diffs unless mandatory for the change.

```json
{
  "schemaVersion": 1,
  "key": "apishield-example",
  "name": "APIShield illustration",
  "version": "1.0.0",
  "scope": "Illustrative backend engineering and API design review metadata.",
  "disciplines": ["backend", "api-design"],
  "applicability": {
    "paths": ["services/**", "api/**"],
    "languages": ["typescript", "python"],
    "changeSignals": ["api-contract-change", "backend-change"]
  },
  "evidenceByTier": {
    "0": ["spectral", "openapi-diff"],
    "1": ["schemathesis", "pact", "newman"],
    "2": []
  },
  "rubricRef": { "key": "apishield-rubric-example", "version": "1.0.0" },
  "interviewRubricRef": null,
  "severityMap": { "api-contract-change": "medium" },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "balanced-example", "version": "1.0.0" },
  "workflowRef": { "key": "review-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The paths, languages, signal identifiers, severity mapping, numerical budget and weight, preset, version and reference keys are illustrative assumptions, not approved defaults. Tier 1 is used here as a placeholder for enhanced evidence; the issue does not assign enhanced tools to a numbered tier, and the schema does not express conditional availability. An empty Tier 2 makes no claim about its intended contents. The null interview reference is an explicit placeholder, not a claim that an interview rubric is unnecessary.

The schema checks structure, not whether references resolve, evidence exists, tools run, or a manifest is registered. `fusion.eligible` cannot encode the low-risk and mandatory-change conditions; a future policy must express and enforce them. This example is not part of the conformance harness and does not establish runtime behavior, per-agent attribution in actual runs, or completion of #507. The [conformance harness](agent-manifest-conformance.md) and [specialist inventory](specialist-inventory.md) cover separate manifest files.
