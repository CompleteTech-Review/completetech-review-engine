# ResilienceGuard manifest illustration

Refs #530 (`CTR-E15-F13-T01`), #790 and the [V1 manifest contract](agent-manifest-contract.md).

This passive example illustrates the published V1 schema for reliability,
resilience and error handling. It is an engineering illustration, not a recovered
Product Spec v1.2 §6 or §6A, a registered specialist, or an executable
configuration. The original sections are unavailable. The [conformance harness](agent-manifest-conformance.md)
and the [canonical ResilienceGuard declaration](../../schemas/specialists/agent-resilience-guard.v1.json)
are now in the repository. This illustration is separate from that declaration;
its key and other values are not the canonical inventory identity. Validation of
this document alone cannot satisfy #530 or establish compliance with the original
specification.

```json
{
  "schemaVersion": 1,
  "key": "resilienceguard",
  "name": "ResilienceGuard",
  "version": "0.1.0",
  "scope": "Review reliability, resilience and error handling.",
  "disciplines": ["reliability", "resilience", "error-handling"],
  "applicability": {
    "paths": ["src/**"],
    "languages": ["typescript"],
    "changeSignals": ["retry-policy", "error-handling"]
  },
  "evidenceByTier": {
    "0": ["retry-policy-validator", "error-taxonomy-validator"],
    "1": ["toxiproxy", "chaos-mesh", "litmus", "fault-hook-tests"],
    "2": []
  },
  "rubricRef": { "key": "resilienceguard-review", "version": "0.1.0" },
  "interviewRubricRef": { "key": "resilienceguard-interview", "version": "0.1.0" },
  "severityMap": {
    "retry-policy": "medium",
    "error-taxonomy": "medium"
  },
  "budgetWeight": 1,
  "budget": {
    "maxTurns": 4,
    "maxInputTokens": 10000,
    "maxOutputTokens": 2000,
    "timeoutMs": 60000
  },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "resilienceguard-default", "version": "0.1.0" },
  "workflowRef": { "key": "resilienceguard-workflow", "version": "0.1.0" },
  "outputs": ["findings"]
}
```

The paths, language, signals, rule names, severity values, budget numbers and
versioned references are illustrative choices, not prescribed values. Tier 0
names the baseline validator capabilities in the issue. Tier 1 illustrates the
issue's enhanced customer-CI evidence; the assignment and separate identifiers
for Chaos Mesh and Litmus are assumptions, not verified §6A semantics. An empty
Tier 2 declares no example evidence there. These identifiers neither install nor
run tools, and the referenced rubrics, preset, workflow and output are unresolved.

The issue describes fusion eligibility for low-risk diffs unless the specialist
is mandatory for the change. V1 exposes only a Boolean and per-agent attribution;
`eligible: true` cannot encode that condition or enforce routing, mandatory status,
or attribution. Likewise, schema validation checks field shapes, not matching,
evidence availability, reference resolution, budget enforcement or registration.
Those semantics and the correct values require separate decisions and evidence.
