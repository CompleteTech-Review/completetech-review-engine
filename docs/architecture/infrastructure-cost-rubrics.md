# Infrastructure and cost specialist contracts

`@ctr/model-registry` defines internal structured-output contracts for the existing
InfraSentry and CostWise specialists. Their rubric references match
`schemas/specialists/agent-infra-sentry.v1.json` and
`schemas/specialists/agent-cost-wise.v1.json` at version `0.1.0`.

InfraSentry reviews Terraform/OpenTofu, Kubernetes, Helm, containers and environment
configuration. Its actionable types are `misconfiguration`, `unsafe-default`,
`missing-resource-limit` and `invalid-manifest`. Its model wire evidence is limited
to a non-empty summary, `source: model`, `tier: 0` and
`evidenceLevel: model_inferred`. The existing domain schema then validates the
entire row and the matching evidence source and level. A model claim cannot state
static, test or runtime evidence.

CostWise reviews cloud resources, compute, storage, bandwidth, sizing and inference
spend. Its types are `cost-regression`, `unused-resource` and `recurring-expense`.
Every result requires a non-empty `resource`, including recurring-expense and
unused-resource results. Estimates must identify assumptions and uncertainty; a
prompt does not establish measured spend or idleness.

Both contracts expose declarative Zod wire shapes for provider schema compilation
and parse all returned finding rows with the existing strict domain schemas. This
rejects unknown fields, free-text verdicts, crossed agent/type pairs and malformed
or conflicting evidence. Empty findings arrays are valid. Domain parsing is still
shape validation: it does not authenticate provenance or bind evidence to a run.

Each `suffix(context)` returns only server-owned instructions. The shared PR
context remains the exact prefix supplied by the caller, including Unicode bytes;
the suffix does not copy or rewrite it. InfraSentry uses the server-owned
`INFRA_SENTRY_PROMPT.instructions`; CostWise uses the existing prompt builder's
rubric suffix.

The map is internal and does not register these contracts with the shared
specialist stage. Stage registration, provider activation and evidence promotion
policy remain separate integration work. The provider schema compiler is exercised
offline with `checkProviderRequest`; no provider call or live infrastructure check
is claimed here.
