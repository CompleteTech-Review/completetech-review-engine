# Illustrative DataGuard manifest

Refs #513 and #790. This passive example uses the [replacement V1 manifest
contract](agent-manifest-contract.md) to illustrate database design and data
integrity declarations. It is not a registered or executable specialist, an
implementation of #513, or a claim about the unavailable original §6A spec.
The separate [DataGuard declaration](../../schemas/specialists/agent-data-guard.v1.json)
is part of the canonical specialist inventory and has different illustrative
policy values; this example is not that declaration.

```json
{
  "schemaVersion": 1,
  "key": "dataguard-example",
  "name": "DataGuard example",
  "version": "1.0.0",
  "scope": "Illustrative database design and data integrity review.",
  "disciplines": ["database-design", "data-integrity"],
  "applicability": {
    "paths": ["**/*.sql", "**/migrations/**"],
    "languages": ["sql"],
    "changeSignals": ["schema-change", "migration-change"]
  },
  "evidenceByTier": {
    "0": ["sqlfluff", "migration-diff-analysis"],
    "1": ["temporary-database-migrations", "explain", "pgtap"],
    "2": []
  },
  "rubricRef": { "key": "dataguard-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "dataguard-interview-example", "version": "1.0.0" },
  "severityMap": { "data-integrity-example": "high" },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": { "eligible": false, "attribution": "per-agent" },
  "defaultPreset": { "key": "balanced-example", "version": "1.0.0" },
  "workflowRef": { "key": "dataguard-workflow-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The issue names SQLFluff and migration diff analysis as baseline evidence, and
migrations on temporary databases, EXPLAIN and pgTAP as enhanced CI evidence.
The example places the latter in tier 1, assuming the replacement contract's
customer-CI tier; it does not establish their availability or execute them.
An empty tier 2 declares no example tool there. The `false` fusion value reflects
#513's dedicated-call requirement; enforcement remains runtime work.

The paths, language and signals are illustrative, not an exhaustive applicability
policy. Under the replacement contract, populated dimensions combine with AND;
matching details and signal detection belong to the router. The severity rule,
weight, budget, preset, workflow, rubric references, output and versions are
placeholder choices, not approved policy or resolved definitions. Schema
validation checks shape, not reference resolution, registration, evidence,
execution, or the issue's complete acceptance. The original specification and
actual specialist policy remain open.
