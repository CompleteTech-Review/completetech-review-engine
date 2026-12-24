# CompleteTech Review · Product Spec v1.2

<!-- ctr-key: CTR-E01-F01-T04 -->

**Recreated edition 2 · 24 December 2026**
[Review lifecycle](review.md) · [Specialists](specialists.md) · [Dashboard and planning](dashboard-and-planning.md) · [Models and commerce](models-and-commerce.md) · [Quality and rollout](quality-and-rollout.md) · [Figures](../figures/README.md)

CompleteTech Review helps developers decide whether a change is ready to merge. For each reviewed commit, the service must explain what it checked, which evidence supports each finding, what remains uncertain and which policy determined the outcome. A separate, optional Planner App helps maintainers turn an idea into an approved GitHub plan.

This edition fulfills the request to recreate the missing specification and figures in [#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236). It expands the [first reconstruction](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1406) from the repository's requirements, manifest, architecture decisions and component contracts. The original wording and drawings remain unavailable. The outcomes below are requirements. A release needs separate evidence that it meets them.

## Who uses the product

| Person                | Task                                                    | Observable result                                                                                                                          |
| --------------------- | ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Developer             | Submit a pull request and address feedback              | One consolidated review identifies the commit, actionable findings and missing checks. A later push preserves the history of each finding. |
| Engineering lead      | Set repository policy, limits and mandatory disciplines | A proposed change cannot weaken its own rules. The review explains how the effective policy selected the work.                             |
| Security reviewer     | Inspect a decision or an override                       | The record identifies evidence, provenance, policy version, authorization and any missing work within the tenant boundary.                 |
| Account administrator | Configure models, connections and spending              | Unavailable routes are visibly blocked. Quotes and actual usage reconcile across retries.                                                  |
| Maintainer            | Plan work with the optional Planner App                 | A writer approves a specific draft. The final receipt matches the objects read back from GitHub.                                           |

## A change from submission to merge

1. **Admit the exact revision.** Authenticate the delivery, resolve the tenant and installation, persist a recoverable handoff and bind the run to the pull request, snapshot and head. Read review policy from the base commit. A redelivery must leave one logical review.
2. **Select the work.** Build bounded shared context once. Apply the [routing floor](review.md#routing-floor), including mandatory disciplines, linked requirements and the verified bot exception. Record the choice, its reasons and the budget. An additive router cannot remove required work.
3. **Gather attributable evidence.** Use the [30 specialist definitions](specialists.md#inventory-and-evidence-sources) and authorized tools. Record model steps, tool observations, costs, missing evidence and failures. An inferred concern alone cannot block by default.
4. **Make and publish a decision.** Policy evaluates the evidence. Recheck the target before writing a sanitized COMMENT review and a stable aggregate check. Missing required work cannot produce a clean pass. Reconcile uncertain writes before retrying.
5. **Explain and recover.** Show the result, cost and gaps on the review page. Preserve identity across worker retries. If the head changes, reconsider the work for the new revision. Never reuse an old decision as evidence that the new commit passed.

For example, a developer changes a login endpoint and its tests. The area table adds API, security and testing disciplines. An unavailable mandatory security check leaves the review incomplete even if the tests pass. The developer sees which evidence is missing. A policy-authorized override records the actor and reason separately. When the developer pushes a fix, the new run must reassess the new head without duplicating an earlier comment or charge.

## Reading the specification

| Chapter                                                        | Questions it answers                                                                         | Source references carried by the planning records |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [Review lifecycle and decision contract](review.md)            | How is a delivery authorized, routed, evaluated, published and recovered?                    | §§1, 4, 4A, 7, 8, 11, 16–18, 31                   |
| [Specialist disciplines and evidence](specialists.md)          | Which sources may each discipline use? Which tools need isolation or customer authorization? | §§6, 6A and Agent 01–30                           |
| [Dashboard and planning experience](dashboard-and-planning.md) | What can a user see and change? Which approval permits a plan write?                         | §§18A, 19, 19A and the planning requirements      |
| [Models, usage and commerce](models-and-commerce.md)           | Which capabilities, terms, limits, quotes and state transitions govern a run?                | §§9, 10, 20–24, 26–29                             |
| [Quality, operations and rollout](quality-and-rollout.md)      | What evidence establishes safety, quality, recovery and readiness at each milestone?         | §§30–33, 36 and CTR-OPS-001 through CTR-OPS-006   |
| [Unified v1 figures](../figures/README.md)                     | How do sources, taxonomy, views, reconciliation and readiness fit together?                  | Figures 00, 05 and 08–16                          |

The section numbers are locators from the [planning manifest](../../planning/manifest.yaml). Some tasks cite several sections together. This guide groups requirements by the decisions a reader needs to make. The [requirements register](../../planning/requirements.md) records the §37 acceptance requirements and product outcomes. The [coverage matrix](../../planning/coverage.md) maps them to tasks. A trace identifies the work to verify. It cannot establish that the work passed.

## Decisions carried forward from §38

| Requirement | Decision                                                                                                                                     | Controlling record                                                                                                        |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| CTR-REQ-053 | Launch for security-sensitive and regulated engineering teams.                                                                               | [ADR 0001](../adr/0001-launch-market.md)                                                                                  |
| CTR-REQ-054 | Use Anthropic API, OpenAI API and an open-weights path through Amazon Bedrock. Activation depends on separate terms and capability evidence. | [ADR 0002](../adr/0002-managed-inference-providers.md) and [ADR 0012](../adr/0012-provider-source-activation-boundary.md) |
| CTR-REQ-055 | Publish COMMENT and one required aggregate check. Automated APPROVE is excluded from v1.                                                     | [ADR 0003](../adr/0003-approve-capability.md)                                                                             |
| CTR-REQ-056 | Use CompleteTech Review under CompleteTech-Review.                                                                                           | [ADR 0004](../adr/0004-product-name.md)                                                                                   |
| CTR-REQ-057 | Deliver Tech Writer as an optional, separate Planner App in M4.                                                                              | [ADR 0005](../adr/0005-tech-writer-delivery.md)                                                                           |
| CTR-REQ-058 | Quote a fixed number of planning units for each session before it begins.                                                                    | [ADR 0006](../adr/0006-tech-writer-pricing.md)                                                                            |

## Scope and unresolved decisions

The [charter](../governance/01-charter.md), [source register](../governance/03-register.md), [accepted decisions](../adr/README.md) and [replacement engineering contract](replacement-contract-v1.md) govern interpretation. This reconstruction creates no additional authority over those sources. The manifest keeps its existing version and approval process.

- The §6A inventory and §7 table come from versioned declarations and code. Specialist activation and evaluation floors still require the evidence described in [quality and rollout](quality-and-rollout.md).
- Figure 13 illustrates the path from a criterion to evidence. No direct historical trace establishes its subject. The split between Figures 08 and 09 and between 05, 10 and 14 follows the responsibilities traced in the manifest.
- A design or local test cannot establish deployed isolation, provider approval, successful publication, planner readback or a billing entitlement. Verify each in its authorized environment.
- The [trial deletion and retention requirements](models-and-commerce.md#trial-cancellation-and-retention) need a decision on overlapping records and holds. The source register also identifies the missing roadmap, brand inputs and mockups.

## Versioning and change control

Change this specification and its figures only through a reviewed pull request. Identify the affected requirements, sources, acceptance evidence and diagrams. Regenerate related exports from the same Mermaid source. Keep a dated entry here and in the [figure index](../figures/README.md) when it changes.

- **Editorial changes** preserve the product version and increment the recreated edition. This includes wording, links and equivalent diagram redraws.
- **Compatible changes to behavior** require a minor product version increase and the applicable ADR. **Incompatible changes** require a major version increase and the applicable ADR. A figure that changes meaning must identify the changed product version and advance its own version.
- Keep the [manifest approval](../governance/manifest-change-control.md) independent. Record the decision and exact version before applying a changed manifest. If originals later surface, preserve their provenance and review differences side by side before changing a requirement.

### Change history

| Date       | Edition                   | Scope                                                                                                                                      |
| ---------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-24 | v1.2, recreated edition 2 | Added five detailed chapters, the decision index, explicit version rules and eleven editable diagrams with SVG and PNG exports.            |
| 2026-12-14 | v1.2, reconstruction 1    | [Initial traced reconstruction and explanatory SVG sketches](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1406). |
