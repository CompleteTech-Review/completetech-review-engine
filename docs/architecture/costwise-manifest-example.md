# CostWise manifest illustration

Refs #578 (CTR-E15-F23-T01), #790, #419 and #236; CTR-REQ-002,
CTR-REQ-024 and CTR-REQ-043.

This passive example illustrates the [replacement V1 manifest contract](agent-manifest-contract.md)
for cost efficiency and operational sustainability. It is not a recovered Product
Spec v1.2 §6 or §6A manifest. The original section remains unavailable; this
example does not establish compliance with it or complete #578. The JSON is not
registered in the illustrative inventory and does not configure or execute an
agent or any tool.

```json
{
  "schemaVersion": 1,
  "key": "costwise-example",
  "name": "CostWise illustration",
  "version": "1.0.0",
  "scope": "Illustrative review of cost efficiency and operational sustainability.",
  "disciplines": ["cost-efficiency", "operational-sustainability"],
  "applicability": {
    "paths": ["infra/**", "**/*.tf"],
    "languages": ["terraform"],
    "changeSignals": ["resource-change"]
  },
  "evidenceByTier": {
    "0": ["infracost", "model-token-cost-estimator"],
    "1": ["opencost", "cloud-billing-api-read-only", "resource-profiler"],
    "2": []
  },
  "rubricRef": { "key": "costwise-review-example", "version": "1.0.0" },
  "interviewRubricRef": { "key": "costwise-interview-example", "version": "1.0.0" },
  "severityMap": {
    "cost-efficiency/estimated-increase": "medium",
    "operational-sustainability/resource-use": "low"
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
  "workflowRef": { "key": "review-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The issue names baseline Infracost (pricing API via the platform proxy) and a
model token-cost estimator, and enhanced OpenCost, read-only cloud billing APIs
and resource profilers. The identifiers above are illustrative declarations;
they neither implement those integrations nor grant access. Tier 1 is an
illustrative mapping of enhanced customer CI evidence; tier 2 is left empty.

The paths, language, change signal, severity rules, weights, limits, versions,
preset and references are assumptions for this example, not approved defaults
or resolved definitions. In the replacement contract, populated applicability
dimensions combine with AND; the example therefore does not claim to cover all
cost-related changes. Routing and glob matching are not performed here. The
interview reference is a placeholder for the Tech Writer rubric mentioned in
#578, not an implemented rubric.

The issue calls for fusion on low-risk diffs unless the agent is mandatory for
the change. V1's `fusion.eligible` boolean cannot express either condition; the
`true` value only illustrates eligibility and per-agent attribution. A router
would need to enforce the conditional rule separately. Schema validation checks
shape, not registration, reference resolution, actual evidence, conditional
fusion, or the conformance and versioned registration required by #578.
