# Glossary

<!-- ctr-key: CTR-E01-F01-T02 -->
<!-- Level 2 source of truth. Definitions cite the spec section they come from. -->

Terms are listed alphabetically. Where a term has a precise product meaning, the
definition is normative for code, policy and customer documentation.

| Term                     | Definition                                                                                                                                                                                        | Source               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- |
| **Agent**                | A versioned specialist review definition (scope, tools, evidence, severity map, budget weight) executed on the shared runtime. The product ships exactly 30.                                      | §4, §37 CTR-REQ-002  |
| **Agent card**           | The dashboard representation of one agent's run: state, context mode, findings, vote, latency and cost.                                                                                           | §19                  |
| **Arbitration**          | The rule-based resolution of disputed findings, including a severity-based veto by a verifier-tier model from a different vendor.                                                                 | §17                  |
| **Claim status**         | The planning system's record of whether an item is an assumption or has been reconciled against an authoritative source.                                                                          | Figure 12            |
| **Context mode**         | Whether an agent turn receives fresh context or continues a previous turn.                                                                                                                        | §11                  |
| **ctr-key**              | The stable planning key (`CTR-E02-F01-T01`) that links an issue, its requirement and its traceability record. It is not a GitHub issue number.                                                    | Figure 12            |
| **Customer billing**     | The charge relationship between a tenant and CompleteTech: disabled, Marketplace, external hosted checkout or enterprise invoice. Raw card data is never stored.                                  | §20, §37 CTR-REQ-014 |
| **Evidence level**       | The strength of support for a finding: `model_inferred`, `static_tool`, `test_reproduced` or `runtime_verified`. The last three may block; `model_inferred` is advisory and never blocks a merge. | §18A, CTR-REQ-025    |
| **Evidence tier**        | The execution tier that produced evidence: Tier 0 (platform baseline tools), Tier 1 (customer CI adapters) or Tier 2 (preview environments and specialist tools).                                 | §18A                 |
| **Finding**              | One review result with a stable fingerprint, agent, severity, evidence level, confidence, file, line and status.                                                                                  | §17                  |
| **Fingerprint**          | The stable identity of a finding across commits, derived from agent, rule, file and anchored line. It prevents duplicate comments on later pushes.                                                | §17, CTR-REQ-027     |
| **Fusion group**         | A configuration that runs several agents in one model turn while preserving per-agent attribution.                                                                                                | §11, CTR-REQ-024     |
| **Inference connection** | A tenant-scoped provider configuration: platform-managed, BYOK or self-hosted, with an approved endpoint and capability record.                                                                   | §10                  |
| **Manifest**             | The approved versioned decomposition of the program (epics, features, tasks, milestones, labels, views).                                                                                          | Figure 12            |
| **Model**                | A provider model made available to tenants through the gateway, addressed by a validated alias.                                                                                                   | §10                  |
| **Model gateway**        | The control plane that routes model turns, enforces budgets, records usage and validates capabilities.                                                                                            | §10                  |
| **Noise budget**         | The maximum number of inline comments and the severity/confidence/evidence thresholds applied before publishing. Default: 10 inline comments.                                                     | §16, CTR-REQ-027     |
| **Planning unit**        | The billable unit for a Tech Writer planning session, quoted before the session starts.                                                                                                           | §20, CTR-REQ-032     |
| **Preset**               | A named workflow shape (for example Adversarial or Security intensive) that selects nodes and agents.                                                                                             | §13                  |
| **Readiness**            | The planning state that says an item is actionable: Ready, Needs triage, Blocked or Needs decision.                                                                                               | Figure 12            |
| **Review unit**          | The billable unit for a review, derived from agent and model work, reserved at admission and settled from actual usage.                                                                           | §20, CTR-REQ-015     |
| **Tech Writer**          | The optional planner application that interviews a user, drafts a scope, verifies it and, after approval, creates issues, milestones and Project items.                                           | §19, §4              |
| **Tier alias**           | A stable name for a model capability class (for example `fast`, `deep`, `verifier`) that resolves to an approved model, so policy does not pin a vendor model directly.                           | §10                  |
| **Verifier tier**        | The model tier used to check drafts or disputed findings; it must come from a different vendor than the producer.                                                                                 | §17, CTR-REQ-036     |
| **Workflow**             | A versioned graph of nodes (trigger, routing, agents, gates, publisher) executed durably for one review.                                                                                          | §13                  |

## Related documents

- `docs/governance/01-charter.md`
- `docs/governance/03-register.md`
- `planning/taxonomy.md`
