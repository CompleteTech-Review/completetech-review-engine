# TestPilot manifest illustration

Refs #430. This is a passive example of the [replacement V1 contract](agent-manifest-contract.md), not a registered or executable specialist. The path, language, signal, severity, budget and reference values below are illustrative choices, not approved TestPilot policy. References and evidence identifiers do not install or run anything.

```json
{
  "schemaVersion": 1,
  "key": "testpilot-example",
  "name": "TestPilot example",
  "version": "1.0.0",
  "scope": "Illustrative testing and quality assurance review.",
  "disciplines": ["testing"],
  "applicability": {
    "paths": ["**/*.ts"],
    "languages": ["typescript"],
    "changeSignals": ["test-change"]
  },
  "evidenceByTier": {
    "0": ["changed-code-to-test-mapping", "existing-check-runs"],
    "1": ["test-runs", "coverage", "hypothesis", "fast-check", "stryker"],
    "2": []
  },
  "rubricRef": { "key": "testpilot-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "testpilot-interview-example", "version": "1.0.0" },
  "severityMap": { "testing/missing-test": "medium" },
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

The issue calls for fusion on low-risk diffs unless TestPilot is mandatory for the change. The V1 boolean does not encode that condition; a future routing/runtime contract must enforce it. Tier assignments here illustrate the issue's baseline and enhanced evidence, not verified coverage of the unavailable original §6A table. The original specification, selected defaults, reference resolution and runtime behavior remain open for this illustration. The separate [specialist inventory](specialist-inventory.md) includes a TestPilot declaration; this example does not register a specialist or alter either inventory. Adding it to the illustrative JSON inventory requires a coordinated update to the inventory and its expected filenames.
