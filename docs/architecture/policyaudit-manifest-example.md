# PolicyAudit manifest: illustrative metadata

Refs #883. This inert example illustrates the published [V1 replacement schema](../../schemas/agent-manifest.v1.schema.json) and its [contract](agent-manifest-contract.md). It is an engineering illustration, not a recovered Product Spec v1.2 §6A or a registered agent.

```json
{
  "schemaVersion": 1,
  "key": "policyaudit-example",
  "name": "PolicyAudit example",
  "version": "1.0.0",
  "scope": "Illustrative compliance, licensing and standards metadata",
  "disciplines": ["compliance", "licensing", "standards"],
  "applicability": {
    "paths": ["**/*"],
    "languages": [],
    "changeSignals": []
  },
  "evidenceByTier": {
    "0": ["scancode", "reuse", "spdx-normalization", "opa-control-mappings"],
    "1": ["ci-sbom", "ci-license-report"],
    "2": []
  },
  "rubricRef": { "key": "example-policy-rubric", "version": "1.0.0" },
  "interviewRubricRef": { "key": "example-writer-interview", "version": "1.0.0" },
  "severityMap": { "example-review": "info" },
  "budgetWeight": 1,
  "budget": { "maxTurns": 1, "maxInputTokens": 1000, "maxOutputTokens": 1000, "timeoutMs": 1000 },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "example-preset", "version": "1.0.0" },
  "workflowRef": { "key": "example-workflow", "version": "1.0.0" },
  "outputs": ["example-policy-findings"]
}
```

The broad path and empty language and signal lists are illustrative assumptions, not actual routing rules. Glob matching is delegated to a router. The named baseline and CI evidence are identifiers only; they do not install tools, collect evidence, or establish evidence availability. Tier 2 is left empty without asserting that no other evidence can exist.

The severity, weight, budget, references and output are placeholders, not approved policy, resolved definitions or operating limits. The schema's fusion boolean cannot express the issue's condition that low-risk diffs are eligible unless the agent is mandatory for the change. A consumer must supply that decision separately; this example does not implement it. Schema validation establishes shape only, not registration, reference resolution, execution, original-spec conformance or acceptance of #883. The [conformance harness](agent-manifest-conformance.md) validates the separate specialist inventory; the [PolicyAudit declaration](../../schemas/specialists/agent-policy-audit.v1.json) is distinct from this illustration.
