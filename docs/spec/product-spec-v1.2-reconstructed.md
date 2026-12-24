# Product Spec v1.2 (reconstructed)

> Rebuilt on 2026-12-14 because the approved original could not be located. This
> is not the approved original or a substitute for an accepted ADR. Corrections
> are welcome. The figure numbers are historical references; the diagrams are new.

## Scope and source of authority

CompleteTech Review has two distinct jobs: review repository changes with attributable evidence,
and help authorized maintainers turn an agreed draft into a traceable GitHub plan. Both must
report incomplete work honestly. This document reconstructs working requirements from tracked
sources; it does not certify implementation, conformance, product approval, or rollout readiness.
Use the source register if sources conflict. Treat a proposed or superseded ADR as historical,
not binding. Scope or authority changes require the repository's ordinary decision process.

Sources: [#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236),
[charter](../governance/01-charter.md), [source register](../governance/03-register.md),
[replacement engineering contract](replacement-contract-v1.md), [#1068](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1068).

## Review admission and recovery

Bind a run to the App, tenant, installation, repository, exact reviewed head and policy/config
revision. Review policy comes from the base branch; a proposed change cannot decide its own
review rules. Authenticate ingress, deduplicate deliveries, durably persist the handoff before
acknowledging success, and recover interruption without duplicating effects. Read worker outcomes
and pending operations before retrying. Keep transport retries distinct from permission to publish
to a newer head. Verify these outcomes using supported storage and authentic run receipts; the
presence of a local fixture or a building block does not establish hosted behavior.

Sources: [requirements](../../planning/requirements.md) CTR-REQ-001/017/020/022/023,
[review lifecycle](../architecture/review-run-lifecycle.md),
[durable ingress](../architecture/durable-webhook-ingress.md),
[ADR 0014](../adr/0014-parallel-durable-ingress-verification.md),
[ingress integration test](../../apps/api/test/durable-ingress.integration.test.ts).

## Routing, models and review execution

Use a versioned workflow and model catalog. Select relevant disciplines and add mandatory
disciplines to the floor; a linked issue's specialist list can add, not remove, a required check.
Emit a decision record that distinguishes configured, selected and completed work. Preserve each
specialist's role and each model step's context mode, findings, vote, latency and cost.
Bound attempts and runtime limits. A canceled required stage, an exhausted budget or missing
required evidence produces a non-passing outcome, not a fallback approval. The documented
30-specialist catalog is a target; require separate evidence of complete manifest conformance
before asserting it.

Sources: [requirements](../../planning/requirements.md) CTR-REQ-002–006/010/016/024/042–046,
[agent manifest contract](../architecture/agent-manifest-contract.md),
[workflow schema](../architecture/workflow-schema.md),
[routing floor](../architecture/routing-floor.md),
[routing-floor regression](../../packages/core/test/routing-floor.test.ts),
[#1322](https://github.com/CompleteTech-Review/completetech-review-engine/pull/1322).

## Evidence, decisions and publication

Keep specialist advice, deterministic policy results and GitHub actions distinct. Every finding
has an evidence level. A model-inferred finding does not block by default. Bind published
material to the current head; apply sanitization, allowed publication scope, noise budgets and
fingerprint deduplication. The reviewed project ADR selects COMMENT plus an aggregate check for v1
and excludes automated APPROVE; older general requirements must not be read as enabling it.
An authorized, auditable incomplete-state override remains distinct from a clean review. Verify
quality with versioned comparisons by preset before claiming a measured quality floor.

Sources: [requirements](../../planning/requirements.md) CTR-REQ-008/009/025–030/049–051,
[ADR 0003](../adr/0003-approve-capability.md),
[finding provenance](../architecture/finding-provenance.md),
[publication sanitization](../architecture/publication-sanitization.md),
[policy resolution tests](../../packages/core/test/policy-resolution.test.ts).

## Tech Writer and planning reconciliation

The Review App must not write issues, milestones or Projects. Use the separate Planner App for
authorized planning changes. Ask at most three questions per round, show reasons for options,
and record how answers change the actual participating experts. A different-vendor verifier
checks the scope, corrects contradictions, and marks unsupported assertions proposed. The
reported specialist count counts only attributable questions or recommendations. Require a user
with write access to approve the exact draft version before non-comment writes. Use stable keys
to resume cleanly, re-read authoritative state, and verify every created object before presenting
a receipt whose counts agree with the approved draft. Drift alerts must remain distinct from
authorized repairs.

Sources: [requirements](../../planning/requirements.md) CTR-REQ-034–041/052,
[manifest](../../planning/manifest.yaml) CTR-E01-F04,
[ADR 0005](../adr/0005-tech-writer-delivery.md),
[comment runtime](../architecture/planner-comment-runtime.md),
[planner write receipt](../architecture/planner-write-receipt.md).

## Deployment, isolation and capacity

Treat managed inference, approved customer API-key connections, and supported self-hosted
connections as distinct routes. The managed product cannot require a customer AI subscription.
A provider appearing in a catalog or an adapter passing offline tests does not authorize live
activation. Keep repository-controlled execution isolated, without mounted credentials and
with explicit resource and network policy. Use the accepted hosting, workflow, storage and
retention decisions. Validate those boundaries in the selected environment before claiming
operational proof; this document neither provisions resources nor changes current permissions.

Sources: [requirements](../../planning/requirements.md) CTR-REQ-007/012/018/031/033/046/047,
[ADR 0002](../adr/0002-managed-inference-providers.md),
[ADR 0008](../adr/0008-hosting-platform-and-iac.md),
[ADR 0009](../adr/0009-temporal-deployment.md),
[ADR 0010](../adr/0010-enforced-tenant-database-sessions.md),
[ADR 0012](../adr/0012-provider-source-activation-boundary.md),
[ADR 0013](../adr/0013-history-table-retention-and-purge.md).

## Entitlements, usage and spending

Keep billing disabled as a supported mode with seeded entitlements and mock inference.
When an approved billing mode is enabled, quote before admission where required, enforce tenant
limits at admission and runtime, and reconcile usage and entitlement changes idempotently.
Do not turn an estimated charge, a skipped check or an exhausted budget into a success.
This reconstruction sets neither pricing nor provider entitlements and does not enable billing.

Sources: [requirements](../../planning/requirements.md) CTR-REQ-011/013–016/021/032/048,
[ADR 0006](../adr/0006-tech-writer-pricing.md),
[billing mode](../architecture/billing-mode.md),
[spend caps](../architecture/spend-caps.md),
[spend-cap regression](../../packages/core/test/spend-caps.test.ts).

## Planning figures and change control

Figures [00](figures/00.md), [05](figures/05.md), [08](figures/08.md),
[09](figures/09.md), [10](figures/10.md), [11](figures/11.md), [12](figures/12.md),
[13](figures/13.md), [14](figures/14.md), [15](figures/15.md), and [16](figures/16.md)
are editable reconstructions. Figure 13 is a proposed placeholder, not a confirmed historical
mapping. Treat the diagrams as explanatory views of traced requirements, not new product rules.

Edit this reconstruction only through reviewed pull requests. Include source traces, affected
criteria and a dated change note. As a proposed convention, use a major revision for incompatible behavior and a minor
revision for compatible clarification; this draft's historical label is not an approved version
number. Version the manifest on its own approval path; a change to architecture or authority
requires the applicable accepted ADR. If the original surfaces, preserve both versions, record
the original's provenance, and review a side-by-side reconciliation before changing requirements.
The reconstruction PR references #236; it does not claim that original files were imported.

Sources: [source register](../governance/03-register.md),
[manifest change control](../governance/manifest-change-control.md),
[definition of done](../governance/definition-of-done.md),
[ADR process](../adr/README.md),
[#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236).

## Open questions

1. Where are the approved original Markdown and editable/exported figure files, and which
   revision and approval receipt identify them?
2. What wording, requirements and table contents outside the available excerpts must be
   reconciled, especially the original §6/§6A inventory and §7 routing rows?
3. What was Figure 13's actual subject, and should the proposed acceptance diagram be replaced
   or moved out of the historical figure sequence?
4. Which nodes and captions in the other ten redrawn figures differ from their original
   equivalents? The 08/09 split and the 05/10/14 distinctions are inferred from overlapping
   manifest traces.
5. Which maintained evidence proves the full specialist catalog, evaluation baselines and
   per-agent floors on supported runtime entry points?
6. Which current environment and acceptance owner can prove durable ingress, isolation and
   end-to-end review publication, separately from the existing offline proofs?
7. Which current owner and receipt establish authorized provider terms, inventory and activation
   for each enabled route? No entitlement, approval or billing activation is inferred here.
8. Which remaining Planner App outcomes have actual read-back receipts on the approved GitHub
   target, and which are only checked in contracts or local fixtures?
9. Who will record acceptance of the reconstruction or amend #236's original-file criterion?
   The charter, ADRs and manifest approval boundaries remain independent.

Sources: [#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236),
[replacement engineering contract](replacement-contract-v1.md), [manifest](../../planning/manifest.yaml),
[requirements](../../planning/requirements.md), [ADR index](../adr/README.md).
