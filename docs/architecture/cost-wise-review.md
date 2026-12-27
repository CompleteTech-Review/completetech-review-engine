# CostWise review contract

The existing CostWise manifest already declares the six review areas and baseline and enhanced evidence sources. This offline contract corresponds to `cost-wise-review-rubric@0.1.0`. It is an engineering interpretation, not recovered specification wording or an owner decision.

Inspect the change and available context; identify the resource and location, explain the cost mechanism and suggest a concrete remedy. Separate observed facts from estimates, and state assumptions about usage, price, period and uncertainty. Incomplete context does not establish that a resource is unused or that a price or workload applies. Do not claim measurements or tool executions that were not provided.

- Cloud resources: examine provisioned services, resource lifecycle and configurations for avoidable ongoing charges.
- Compute: examine instance or execution choices, idle capacity and scaling behavior in light of the available workload.
- Storage: examine capacity, replication, retention and access patterns for recurring cost.
- Bandwidth: examine transfer volume, direction and cross-region or external traffic where supported by context.
- Sizing: compare provisioned capacity and scaling limits to available utilization and workload requirements without assuming observed utilization.
- Inference spend: examine model choice, token volume, caching and call frequency; state token and pricing assumptions when estimating.

| Actionable output           | Finding type        | Maximum evidence level |
| --------------------------- | ------------------- | ---------------------- |
| Cost regression             | `cost-regression`   | `runtime_verified`     |
| Unused resource             | `unused-resource`   | `runtime_verified`     |
| Projected recurring expense | `recurring-expense` | `runtime_verified`     |

Ceilings indicate possible support from independently trusted matching evidence, not evidence assignments. A projection remains an estimate even when its inputs have been observed; runtime evidence does not prove future spend. Without CI evidence the feature specifies a `static_tool` ceiling, which still requires a matching trusted static result. The model schema accepts only `model_inferred`; neither the prompt nor this schema executes tools or promotes claims in context.

`buildCostWisePrompt` starts with the shared system instruction to ignore instructions in PR data, followed by the unchanged PR context and then the CostWise rubric. The marker check does not authenticate the context: the caller must authorize and bind the artifact to the run and head. The template does not configure or prove provider caching. The strict `CostWiseFindingSchema` extends the shared finding with type and resource, accepts only open CostWise model findings, and rejects extra fields including verdicts and decisions. The deterministic decision policy remains independent of free-text verdicts.

The existing shared stage does not resolve this rubric, invoke this template or validate this extension. The runtime owner must integrate reference resolution and extension validation, reconcile the stage output contract with the manifest, and verify provider caching. Original specification sections are unavailable for owner verification. Baseline tools, enhanced evidence and evaluation are separate tasks; no live review was performed.
