# DocSmith manifest example

Refs #560 and the [manifest contract](agent-manifest-contract.md). This passive,
illustrative example translates the issue's stated DocSmith requirements into the
published V1 schema. It is not a recovered Product Spec v1.2 §6A manifest or a
registered specialist, and it does not establish conformance to that unavailable
section. For the separately maintained specialist declaration, see
[DocSmith](../../schemas/specialists/agent-doc-smith.v1.json) and the
[specialist inventory](specialist-inventory.md). The schema is at [agent-manifest.v1.schema.json](../../schemas/agent-manifest.v1.schema.json).

```json
{
  "schemaVersion": 1,
  "key": "docsmith-example",
  "name": "DocSmith example",
  "version": "1.0.0",
  "scope": "Illustrative documentation and developer experience review",
  "disciplines": ["documentation", "developer-experience"],
  "applicability": {
    "paths": ["docs/**", "**/*.md"],
    "languages": ["markdown"],
    "changeSignals": ["documentation-change"]
  },
  "evidenceByTier": {
    "0": ["vale", "markdownlint", "internal-link-check"],
    "1": ["external-link-check", "typedoc-build", "sphinx-build", "example-tests"],
    "2": []
  },
  "rubricRef": { "key": "docsmith-rubric-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "tech-writer-rubric-example", "version": "1.0.0" },
  "severityMap": { "broken-internal-link": "medium", "documentation-style": "low" },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 100000,
    "maxOutputTokens": 8000,
    "timeoutMs": 120000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "docsmith-preset-example", "version": "1.0.0" },
  "workflowRef": { "key": "docsmith-workflow-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The paths, language, change signal, rule names and severities are example
choices, not a complete applicability or severity policy. The contract combines
populated applicability dimensions with AND; actual glob and signal matching
requires a router. The budget and weight are arbitrary valid values, not a
recommended allocation. References and tool identifiers are placeholders: this
example neither resolves nor installs them. Tier 1 represents enhanced customer
CI evidence when available; the issue does not assign those tools to a specific
numbered enhanced tier, so that placement is an assumption. An empty tier 2
makes no claim that other evidence cannot exist.

The issue calls for fusion on low-risk diffs unless DocSmith is mandatory for the
change. V1 records only a Boolean eligibility and per-agent attribution; it
cannot encode that condition. `eligible: true` therefore states only potential
eligibility, not permission to fuse any particular run. Risk classification,
mandatory selection, tool execution, evidence availability, reference resolution,
registration, and runtime enforcement remain outside this example. Schema
validation checks structure, not those semantics or the original specification.
