# TrustKeeper manifest illustration

Refs #517 (`CTR-E15-F10-T01`); CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

This passive example illustrates the [V1 manifest schema](../../schemas/agent-manifest.v1.schema.json), not a registered specialist or a recovered Product Spec v1.2 §6A manifest. The original section is unavailable; see the [replacement contract](agent-manifest-contract.md). The issue describes authentication, authorization and privacy applicability; baseline OPA/Rego policy evaluation, ASVS mapping and Presidio on text outputs; enhanced OAuth/OIDC harnesses and authenticated cross-tenant API tests; and a dedicated, never-fused call.

```json
{
  "schemaVersion": 1,
  "key": "trustkeeper-example",
  "name": "TrustKeeper illustration",
  "version": "1.0.0",
  "scope": "Illustrative authentication, authorization and privacy review metadata.",
  "disciplines": ["authentication", "authorization", "privacy"],
  "applicability": {
    "paths": ["auth/**", "privacy/**"],
    "languages": ["typescript"],
    "changeSignals": ["identity-change", "permission-change", "personal-data-change"]
  },
  "evidenceByTier": {
    "0": ["opa-rego", "asvs-mapping", "presidio-text"],
    "1": ["oauth-oidc-harness", "authenticated-cross-tenant-api-tests"],
    "2": []
  },
  "rubricRef": { "key": "trustkeeper-rubric-example", "version": "1.0.0" },
  "interviewRubricRef": null,
  "severityMap": { "privacy-exposure": "high" },
  "budgetWeight": 1,
  "budget": { "maxTurns": 4, "maxInputTokens": 100000, "maxOutputTokens": 8000, "timeoutMs": 120000 },
  "fusion": { "eligible": false, "attribution": "per-agent" },
  "defaultPreset": { "key": "balanced-example", "version": "1.0.0" },
  "workflowRef": { "key": "review-example", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

All paths, languages, signals, severity, budgets, references, preset and version are illustrative assumptions, not approved defaults. Tier 1 is a placeholder for enhanced evidence; the issue does not assign a numbered enhanced tier. Empty Tier 2 and the null interview reference do not decide their eventual contents. Tool identifiers are metadata only: this example runs nothing and establishes no evidence.

Schema conformance alone does not resolve references, register or enable an agent, enforce a dedicated call, establish runtime behavior, or satisfy the original §6A requirements. The conformance dependency and original acceptance criteria remain open.
