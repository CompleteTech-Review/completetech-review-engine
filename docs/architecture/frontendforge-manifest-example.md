# FrontendForge manifest illustration

Refs #503 and #790. This passive example illustrates the repository’s
[replacement V1 contract](agent-manifest-contract.md); it is not a recovered
Product Spec v1.2 §6A manifest, a registered specialist, or evidence of runtime
acceptance. The original §6 and §6A remain unavailable. The separate
[specialist inventory](specialist-inventory.md) includes a FrontendForge
declaration and is checked by the [conformance harness](agent-manifest-conformance.md).
This example is not that declaration; full issue acceptance remains open.

```json
{
  "schemaVersion": 1,
  "key": "frontendforge",
  "name": "FrontendForge",
  "version": "0.1.0",
  "scope": "Frontend engineering",
  "disciplines": ["frontend-engineering"],
  "applicability": {
    "paths": ["apps/web/**"],
    "languages": ["javascript", "typescript"],
    "changeSignals": ["frontend-change"]
  },
  "evidenceByTier": {
    "0": ["eslint-framework-plugins"],
    "1": ["tsc", "vitest-testing-library", "jest-testing-library", "framework-build"],
    "2": []
  },
  "rubricRef": { "key": "frontendforge-review", "version": "0.1.0" },
  "interviewRubricRef": { "key": "frontendforge-interview", "version": "0.1.0" },
  "severityMap": { "frontend-finding": "medium" },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 20000,
    "maxOutputTokens": 4000,
    "timeoutMs": 60000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "frontend-default", "version": "0.1.0" },
  "workflowRef": { "key": "frontend-review", "version": "0.1.0" },
  "outputs": ["frontend-findings"]
}
```

The path, languages and change signal are narrow illustrative choices, not a
complete applicability policy. Matching and signal resolution are not defined
by this example. Tier 0 names the baseline ESLint framework plugins; tier 1
names enhanced customer CI evidence described by #503. Tier 2 is empty as an
example, not a claim that no other evidence can apply. These identifiers are
labels only; they do not install, invoke, or establish availability of tools.

The severity mapping, weight, budget, version, preset, outputs and references
are placeholders, not approved values or resolved definitions. In particular,
the V1 boolean cannot express the issue’s condition that fusion is eligible on
low-risk diffs unless the specialist is mandatory for the change. The `true`
value only illustrates the schema shape; the separate
[eligibility check](specialist-eligibility.md) must be applied with trusted inputs
to enforce that condition. Schema validity cannot establish conformance to the unavailable
original specification, registration, evidence collection, or a measured
evaluation floor.
