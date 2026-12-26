# InfraSentry manifest illustration

Refs #817. This fictional record illustrates the [replacement V1 contract](agent-manifest-contract.md) for infrastructure and configuration management. It is not a registered specialist, a recovered §6A specification, or evidence that any tool ran. Values, reference keys, severities and budgets are illustrative assumptions, not approved operating policy.

```json
{
  "schemaVersion": 1,
  "key": "infra-sentry",
  "name": "InfraSentry",
  "version": "1.0.0",
  "scope": "Infrastructure and configuration management",
  "disciplines": ["infrastructure-configuration"],
  "applicability": {
    "paths": ["infra/**", "config/**"],
    "languages": ["hcl", "yaml"],
    "changeSignals": ["infrastructure-change", "configuration-change"]
  },
  "evidenceByTier": {
    "0": ["tflint", "checkov", "trivy-config", "kubeconform", "helm", "conftest"],
    "1": ["terraform-validate", "opentofu-validate"],
    "2": ["terraform-plan", "opentofu-plan"]
  },
  "rubricRef": { "key": "infra-rubric", "version": "1.0.0" },
  "interviewRubricRef": null,
  "severityMap": { "configuration-concern": "medium" },
  "budgetWeight": 1,
  "budget": { "maxTurns": 3, "maxInputTokens": 10000, "maxOutputTokens": 2000, "timeoutMs": 60000 },
  "fusion": { "eligible": true, "attribution": "per-agent" },
  "defaultPreset": { "key": "infra-preset", "version": "1.0.0" },
  "workflowRef": { "key": "infra-workflow", "version": "1.0.0" },
  "outputs": ["findings"]
}
```

The issue names baseline tools and enhanced validate/plan evidence, but does not assign the latter individually to tiers 1 and 2; this example's allocation is an assumption. Terraform/OpenTofu validate and plan require provider plugins. Tool identifiers are illustrative and unresolved. Empty or declared tool lists do not classify observed evidence or imply execution; missing evidence must not be represented as a successful check.

Paths, languages and change signals are metadata: the schema does not define matching syntax or prove routing. `fusion.eligible` cannot express the issue's low-risk and mandatory-change conditions. The schema validates shapes, not those conditions, reference existence, registry membership, enforcement, tool availability or conformance of a running agent. The [conformance harness](agent-manifest-conformance.md) and a separate [InfraSentry declaration](../../schemas/specialists/agent-infra-sentry.v1.json) now exist; this fictional illustration is not that declaration and does not resolve #817.
