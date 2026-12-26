# SpecTrace manifest illustration

Refs #802 (`CTR-E15-F01-T01`), #790 and #236. This passive example illustrates
SpecTrace's product requirements and business logic scope using the
[replacement V1 contract](agent-manifest-contract.md) and its
[published schema](../../schemas/agent-manifest.v1.schema.json). It is not a
recovered Product Spec v1.2 §6 or §6A manifest, a registered specialist, or
proof that #802 is complete. The original specification remains unavailable.

```json
{
  "schemaVersion": 1,
  "key": "spectrace",
  "name": "SpecTrace",
  "version": "1.0.0",
  "scope": "Product requirements and business logic",
  "disciplines": ["product-requirements", "business-logic"],
  "applicability": {
    "paths": ["docs/requirements/**", "features/**", "src/**"],
    "languages": [],
    "changeSignals": ["requirements-change", "business-logic-change"]
  },
  "evidenceByTier": {
    "0": ["linked-issues", "linked-projects", "gherkin-features", "requirement-trace"],
    "1": ["business-invariant-test-results"],
    "2": []
  },
  "rubricRef": { "key": "spectrace-review-rubric", "version": "1.0.0" },
  "interviewRubricRef": { "key": "spectrace-tech-writer-interview", "version": "1.0.0" },
  "severityMap": {
    "requirement-mismatch": "high",
    "trace-gap": "medium"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 10,
    "maxInputTokens": 100000,
    "maxOutputTokens": 10000,
    "timeoutMs": 300000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "spectrace-default", "version": "1.0.0" },
  "workflowRef": { "key": "spectrace-workflow", "version": "1.0.0" },
  "outputs": ["requirement-findings"]
}
```

The paths, unrestricted language list, signal names, rule severities, weight,
limits, versions, and reference identifiers are illustrative assumptions, not
approved policy or installed definitions. Tier 0 names the issue's baseline
linked issues and Projects, Gherkin feature files, and requirement trace. The
example places enhanced business-invariant test-runner results in tier 1 as an
assumption; it does not establish the unavailable §6A table. Empty tier 2 makes
no claim that further evidence is unnecessary. Identifiers do not fetch evidence
or grant tool permissions.

The issue calls for fusion on low-risk diffs unless SpecTrace is mandatory for
the change. V1's `eligible` boolean cannot express those conditions; `true` is
only a schema-shaped placeholder and does not authorize fusion. Schema
validation checks structure, not path matching, reference resolution, evidence
availability, severity policy, budget enforcement, registration, per-agent
attribution in execution, or conformance with the original specification. The
rubric, interview rubric, preset, workflow and output references are illustrative
and may not resolve. The [conformance checks](agent-manifest-conformance.md) cover the published
inventories, not this inline example. Remaining #802 acceptance work requires
separate verification.
