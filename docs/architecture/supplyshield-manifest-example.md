# SupplyShield manifest example

Refs #424. This passive, illustrative V1 manifest describes dependency and
supply-chain review metadata. It is not a registered agent or evidence that any
review or tool ran. The original Product Spec §6A is unavailable; this example
makes no claim to reproduce it. It uses the published replacement schema in
[`schemas/agent-manifest.v1.schema.json`](../../schemas/agent-manifest.v1.schema.json).

```json
{
  "schemaVersion": 1,
  "key": "supply-shield",
  "name": "SupplyShield",
  "version": "0.0.1",
  "scope": "Illustrative dependency and supply-chain review",
  "disciplines": ["supply-chain"],
  "applicability": {
    "paths": ["**/package-lock.json", "**/Dockerfile"],
    "languages": [],
    "changeSignals": ["dependency-change"]
  },
  "evidenceByTier": {
    "0": ["osv-scanner", "dependency-review-api", "trivy-filesystem", "syft"],
    "1": ["cosign-verification", "built-image-scan"],
    "2": []
  },
  "rubricRef": { "key": "example-rubric", "version": "0.0.1" },
  "interviewRubricRef": null,
  "severityMap": { "example-dependency-rule": "high" },
  "budgetWeight": 1,
  "budget": { "maxTurns": 1, "maxInputTokens": 1000, "maxOutputTokens": 1000, "timeoutMs": 1000 },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "example-preset", "version": "0.0.1" },
  "workflowRef": { "key": "example-workflow", "version": "0.0.1" },
  "outputs": ["example-finding"]
}
```

The path and signal identifiers, rule, budget, version and references are
examples, not approved routing, severity or allocation policy. The issue names
four baseline evidence sources and enhanced verification and built-image evidence;
placing the enhanced identifiers in tier 1 is an illustrative assumption. The
schema validates identifier syntax, not the existence or meaning of a tool, and
does not resolve references. Empty tier 2 and null interview rubric represent no
declarations in this example. The eligibility flag does not express the issue's
condition that mandatory agents remain dedicated; a consumer would need separate
policy to enforce that condition. Schema validity does not establish registration,
conformance to the unavailable original specification, or operational capability.
