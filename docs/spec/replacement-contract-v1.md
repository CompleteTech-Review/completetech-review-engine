# Replacement engineering contract v1.2

<!-- ctr-key: CTR-E01-F01-T04 -->

Status: new engineering contract for implementation and acceptance, recorded under
[#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236).
It is **not Product Spec v1.2**, a reconstruction of that text, or the missing
Unified v1 figures. It does not establish that any capability below is implemented.

## Authority and scope

The owner authorized reasoned, explicitly identified replacement contracts on
2026-11-12 when original sources cannot be recovered. This contract makes the
integration and evidence boundaries explicit using the committed
[requirements](../../planning/requirements.md), task acceptance in the
[manifest](../../planning/manifest.yaml), and accepted ADRs
[0008](../adr/0008-hosting-platform-and-iac.md) and
[0009](../adr/0009-temporal-deployment.md), and
[0010](../adr/0010-enforced-tenant-database-sessions.md), and
[0012](../adr/0012-provider-source-activation-boundary.md). These inputs retain their authority;
this contract cannot relax them. It adds no new product feature or vendor choice.

The [source register](../governance/03-register.md) governs precedence. If an
original source is recovered, compare it with this contract through a PR and
record any behavior change as an explicit decision. Do not silently replace this
contract or claim it is an imported original. Component contracts may define
missing details with their derivation, limits and testable acceptance recorded;
references to unavailable spec sections are not verification of those sections.

## Boundary contracts and acceptance evidence

| Boundary                       | Required behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Evidence needed                                                                                                                                                                                   | Trace                                                                                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Identity and admission         | Identify the App, installation, tenant, repository and exact PR head. Keep review and planner Apps separate; the review App has no issue, milestone or Project write permission. Check live actor permissions for commands; deny missing authority. Read review policy from the base branch, never from proposed PR changes.                                                                                                                                                                             | Cross-tenant and revoked-access rejection tests; a run trace bound to the immutable head and policy version.                                                                                      | CTR-REQ-001, CTR-REQ-018, CTR-REQ-023, CTR-REQ-030, CTR-REQ-034                                        |
| Webhook to durable work        | Verify the App-specific signature; persist and enqueue before success acknowledgement. Deduplicate delivery IDs. Retry, reconciliation and consumer replay must not duplicate review effects.                                                                                                                                                                                                                                                                                                            | Real supported database/queue tests across duplicates, failed enqueue, restart and replay; measured acknowledgement latency against the 10-second requirement.                                    | CTR-REQ-017, CTR-REQ-020                                                                               |
| Review execution               | Pin the workflow and context versions for each run. Preserve mandatory disciplines when routing. Bound retries, turns and resource use; propagate required-stage failure or cancellation to a non-passing failed or incomplete outcome. A placeholder or zero-work execution does not establish a completed review.                                                                                                                                                                                      | Replay and failure tests; traces from admitted work through actual required-stage execution and policy evaluation, including missing evidence and exhausted budget.                               | CTR-REQ-003, CTR-REQ-004, CTR-REQ-016, CTR-REQ-017, CTR-REQ-044, CTR-REQ-045, CTR-REQ-049              |
| Models and specialist evidence | Use tenant-approved models and declared capabilities. Preserve per-specialist attribution, context mode, usage and cost. Validate structured findings and their evidence levels before policy evaluates them; model-inferred findings cannot block by default.                                                                                                                                                                                                                                           | Adapter conformance against mock and live supported providers; capability records; exactly 30 conforming specialist definitions and per-agent evaluation floors for the complete catalog outcome. | CTR-REQ-002, CTR-REQ-005, CTR-REQ-006, CTR-REQ-010, CTR-REQ-024, CTR-REQ-025, CTR-REQ-046              |
| Untrusted execution            | Run repository-controlled tools only in the selected isolated sandbox with no mounted credentials, restricted network access and bounded CPU, memory, filesystem and time. Enforce tenant access to stored evidence.                                                                                                                                                                                                                                                                                     | Tests on the actual isolation technology for host/secret access, limits and egress; cross-tenant evidence retrieval rejection. Source configuration alone is insufficient.                        | CTR-REQ-018, CTR-REQ-033; ADR 0008                                                                     |
| Policy and publication         | Keep model votes, agent decisions and GitHub review events distinct. Compute policy from actual results. Required-work failure cannot become passing review or approval. Apply the default COMMENT policy, sanitization, noise budget, deduplication and current-head checks before GitHub writes. APPROVE and REQUEST_CHANGES require organization opt-in and path scope, and are dismissed or superseded on new pushes. Authorized overrides of fail-closed incomplete states require an audit record. | End-to-end GitHub sandbox-repository tests for a valid review, stale head, retry, incomplete required work, denied approval and sanitized output.                                                 | CTR-REQ-008, CTR-REQ-009, CTR-REQ-016, CTR-REQ-025, CTR-REQ-027, CTR-REQ-028, CTR-REQ-029, CTR-REQ-030 |
| Billing and planning           | Disabled billing remains usable with seeded entitlements. Enabled billing reconciles usage idempotently. Planner writes require live write access and approval of the exact draft version, then read-back verifies every created object.                                                                                                                                                                                                                                                                 | Disabled-billing review flow; duplicate/refund/partial-failure accounting tests; denied/stale draft approval and repeated publication tests with receipts matching approved counts.               | CTR-REQ-011, CTR-REQ-015, CTR-REQ-038, CTR-REQ-039, CTR-REQ-040, CTR-REQ-052                           |

These are integrated outcomes. A migration, interface, pure function, mock path or
Terraform module may independently satisfy a bounded child task, but does not
prove the end-to-end outcome. Keep unmet parent criteria open. Record the exact
code head, environment, commands, results, skipped work and external prerequisites
with each acceptance claim. Distinguish local/emulated services from the selected
hosted services, and fresh execution from cached results.

The [Definition of Done](../governance/definition-of-done.md) continues to apply.
For the owner's current orchestration run, every final PR head additionally needs
two independent fresh-context zero-finding reviews; any later change invalidates
both acceptances. These execution instructions do not retroactively certify old
reviews or historical merges.

## Recovery record and remaining source gap

Recovery attempts on 2026-11-12 found no original source:

- The engine tree and local Git history for `docs/spec/` and `docs/figures/` had no
  original files. #236's existing discussion supplied no retrievable source link.
- The accessible organization repository listing contained the engine, Project
  Architect, evaluation, Action and sandbox repositories. Their main-branch file
  trees had no original Review specification or Unified figure paths. Project
  Architect's README explicitly describes a separate v0.3.2 specification; it is
  not substituted for Review's missing sources.
- Connected Pages searches for `CompleteTech`, `Product Spec v1.2` and `Unified v1`
  returned only an unrelated tutorial. The listed Space was unrelated and its
  scoped search returned access denied. This is bounded access evidence, not a
  claim that no private or inaccessible originals exist.

The original files remain unavailable. Mockups, Brand Standard v2, the delivery
playbook and the external roadmap remain separate.

## Version and change control

**2026-12-24 · Source update for version 1.2.** The recreated
[Product Spec v1.2](product-spec-v1.2-reconstructed.md) and
[eleven editable figures and exports](../figures/README.md) are working
sources. Original import and comparison remain open under #236. This
editorial update leaves the engineering boundaries above unchanged.

Version 1.2 (2026-11-14): recognize accepted ADR 0012 and its provider source and
activation boundary; existing requirements and activation approvals are unchanged.

Version 1.1 (2026-11-13): recognize accepted ADR 0010 for tenant database sessions
and its supersession of the proposed ADR 0007; existing boundary requirements are
unchanged.

Version 1.0 (2026-11-12): initial replacement boundary contract; no original text
imported. Changes require a reviewed PR with requirement traces and acceptance
impact. Increment the major version for incompatible boundary changes and the
minor version for compatible clarifications. Record a dated change entry here.
Changes that select or alter architecture require an ADR; changes to the approved
manifest follow its independent version/approval process. An original-source
import records its own upstream version and provenance separately.
