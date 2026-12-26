# ShipReady manifest: passive example

Refs #434, CTR-REQ-002 and CTR-REQ-043. Issue #434 calls for deterministic policy rather than a model verdict, baseline Checks/Rulesets APIs, findings database and policy engine, and a versioned conformant manifest. This document illustrates the replacement [v1 contract](agent-manifest-contract.md); it does not implement or register ShipReady. The separate [specialist inventory](specialist-inventory.md) includes a provisional ShipReady declaration with different illustrative values. Original §6A is unavailable, so this is not a claim of original-spec conformance.

```json
{
  "schemaVersion": 1,
  "key": "ship-ready-example",
  "name": "ShipReady illustrative example",
  "version": "1.0.0",
  "scope": "Illustrative deterministic readiness policy declaration; no model verdict.",
  "disciplines": ["production-readiness"],
  "applicability": {
    "paths": ["**/*"],
    "languages": [],
    "changeSignals": []
  },
  "evidenceByTier": {
    "0": ["checks-api", "rulesets-api", "findings-database", "policy-engine"],
    "1": [],
    "2": []
  },
  "rubricRef": {
    "key": "ship-ready-rubric-example",
    "version": "1.0.0"
  },
  "interviewRubricRef": null,
  "severityMap": {
    "unresolved-blocker": "blocker"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": {
    "eligible": false,
    "attribution": "per-agent"
  },
  "defaultPreset": {
    "key": "ship-ready-preset-example",
    "version": "1.0.0"
  },
  "workflowRef": {
    "key": "ship-ready-policy-example",
    "version": "1.0.0"
  },
  "outputs": ["readiness-result"]
}
```

The unrestricted path and empty language/signal lists are illustrative applicability assumptions. Tier 0 names are placeholders for the issue’s baseline sources; empty later tiers do not decide their eventual policy. The severity rule, budget, version, rubric, preset, workflow and output identifiers are illustrative choices, not approved policy or resolved references. The scope describes the intended deterministic character, but the schema cannot enforce it or establish how readiness is calculated. Schema validity grants no access and proves neither execution nor registration.
