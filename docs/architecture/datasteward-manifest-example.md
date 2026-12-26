# DataSteward manifest example

Refs #554 (`CTR-E15-F18-T01`), #790, CTR-REQ-002, CTR-REQ-024 and
CTR-REQ-043. This is a passive illustration using the published
[replacement V1 schema](../../schemas/agent-manifest.v1.schema.json), not a
recovered Product Spec v1.2 §6 or §6A definition. Those original sections are
unavailable. It is not a registered or executable specialist, and its references
are illustrative identifiers, not installed tools, rubrics, presets or workflows.

```json
{
  "schemaVersion": 1,
  "key": "datasteward-example",
  "name": "DataSteward example",
  "version": "1.0.0",
  "scope": "Illustrative review of data management and governance.",
  "disciplines": ["data-governance"],
  "applicability": {
    "paths": ["data/**", "dbt/**"],
    "languages": ["sql", "yaml"],
    "changeSignals": ["data-model-change"]
  },
  "evidenceByTier": {
    "0": ["data-classification-rules", "retention-deletion-review", "dbt-project-parsing"],
    "1": ["great-expectations", "pandera", "dbt-tests", "retention-harnesses"],
    "2": []
  },
  "rubricRef": { "key": "datasteward-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "datasteward-interview-example", "version": "1.0.0" },
  "severityMap": {
    "data/classification-gap": "medium",
    "data/retention-gap": "high"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "balanced-example", "version": "1.0.0" },
  "workflowRef": { "key": "review-verify-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The path, language and signal choices, rule names and severities, weight,
ceilings, and reference versions are assumptions for this example, not approved
routing or allocation policy. The paths and identifiers are illustrative and do
not claim complete coverage. The tier assignments follow the issue's baseline
and enhanced categories; they do not establish that the named evidence exists or
is available. Tier 2 is empty solely for this illustration.

The issue describes fusion eligibility on low-risk diffs unless mandatory for the
change. V1's `eligible` boolean declares eligibility, and the manifest declares
per-agent attribution; neither enforces the risk or mandatory-change condition.
The existing `evaluateSpecialistFusion` check applies those conditions: it allows
only low risk and excludes mandatory specialists. See
[specialist eligibility](specialist-eligibility.md) for the full check. Runtime
integration still needs to supply the trusted risk class and complete mandatory
agent list for the same change and use the result. Schema validation checks
document shape, not reference resolution, actual execution,
registration, evidence quality, routing, or satisfaction of the issue. See the
[manifest contract](agent-manifest-contract.md) for the replacement field
semantics and limitations.
