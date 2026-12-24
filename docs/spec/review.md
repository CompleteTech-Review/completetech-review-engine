# Review lifecycle and decision contract

## Purpose and scope

CompleteTech Review evaluates repository changes against a defined policy and returns attributable findings, a consolidated GitHub review and an aggregate check. A review must say what was examined, what required work completed and whether the result is blocking, non-blocking or incomplete. A successful transport operation or an empty workflow is not proof of a completed review. CTR-REQ-001, CTR-REQ-008, CTR-REQ-009 and CTR-REQ-049 define the review's identity, truthful publication and explicit incomplete outcome. The separate Planner App handles authorized planning writes. The Review App has no issue, milestone or Project write permission (CTR-REQ-034).

Requirements in this section describe product outcomes. The linked component contracts identify narrower implementations and evidence. A pure function, fixture, queue acknowledgement or configured worker does not establish a deployed end-to-end review. The [replacement engineering contract](replacement-contract-v1.md) describes the evidence needed across these boundaries.

## Admission, identity and policy

Authenticate each GitHub delivery with the appropriate App's signature and resolve the installation and repository through trusted bindings. Bind admitted work to the App, tenant, installation, repository, pull request, exact head SHA and configuration revision. Reject unknown, suspended, ambiguous, cross-tenant or cross-App identities. Webhook content cannot confer authority. A manual command also requires the actor's live repository permission and the same current repository, pull request and head. Repository changes and instructions are untrusted content and cannot grant tools, credentials or publication authority (CTR-REQ-001, CTR-REQ-017, CTR-REQ-018).

Read `.github/multi-agent-review.yml` from the base branch, never from the proposed head. Organization policy sets the inherited floor. Repository settings may add mandatory agents and tighten inherited thresholds or limits, but cannot remove mandatory work, expand permitted providers or budgets, or disable inherited security requirements. Omitted settings inherit. Path exclusions and presets cannot suppress organization-mandatory review. Enterprise policy can add denials but cannot reverse a platform denial, and an error in enterprise evaluation fails closed. Record the source revision and effective policy with the run (CTR-REQ-023). See [repository policy](../architecture/repository-policy.md) and [enterprise policy](../architecture/enterprise-policy.md).

## Durable handoff and recovery

Persist verified delivery and handoff before acknowledging accepted work. CTR-REQ-020 requires acknowledgement within ten seconds, reconciliation of failed deliveries and idempotency by delivery ID. Delivery deduplication and logical review deduplication are separate. Different delivery IDs can refer to the same review, so the run identity also binds its tenant, pull request, captured snapshot and head. The snapshot's installation binding prevents cross-installation reuse. A queued delivery confirms the handoff. Review completion requires a separate result.

A pending side effect may already have happened. Persist a stable idempotency key for each logical write, reconcile pending state with the authoritative destination before retrying, and re-read completed state. Review, check and status writes need separate keys. Recovery after interruption must inspect worker outcomes and outstanding operations before retrying. A transport retry never authorizes publication against a newer head. See [durable ingress](../architecture/durable-webhook-ingress.md) and [idempotency keys](../architecture/idempotency-keys.md).

An admitted run can enter the queue or start running directly. Failure or cancellation may end it before execution. The transition table is a pure contract. Its use by the worker and the outcome of competing terminal writes require separate integration tests. The [lifecycle contract](../architecture/review-run-lifecycle.md) makes the first committed terminal status, decision and reason canonical and permits only an exact replay. Execution failure or timeout is incomplete and maps to a failing check. Cancellation or blocking is incomplete and maps to action required. Completed evaluation may also be incomplete when required evidence is missing. These failure projections use COMMENT and fail-closed behavior. Observable reconciliation is required for lost webhooks, provider errors, stale commits and worker failures (CTR-REQ-016, CTR-REQ-017, CTR-REQ-049).

## Routing floor

Classify changed paths with the versioned taxonomy, assess risk and labels, and select relevant specialists. For normal routing, combine the area mappings with applicable mandatory conditions and effective policy requirements. A verified dependency bot follows the exception below. A linked issue's Specialists field adds to this floor and cannot remove an agent (CTR-REQ-003, CTR-REQ-042). Preserve reasons, source and versions in the routing decision, including configured, selected and completed work. Resolve executable manifests separately, and do not represent selection as execution.

The following is the current `ctr-routing-floor-v1` replacement mapping for `ctr-areas-v1`, transcribed from the [table in code](../../packages/core/src/routing-floor-table.ts). A path can match more than one area.

| Changed area     | Required catalog keys             |
| ---------------- | --------------------------------- |
| `ai-ml`          | `model-guard`                     |
| `api`            | `api-shield`                      |
| `auth-security`  | `threat-sentinel`, `trust-keeper` |
| `ci-cd`          | `pipeline-guard`                  |
| `configuration`  | `infra-sentry`                    |
| `database`       | `data-guard`                      |
| `dependencies`   | `supply-shield`                   |
| `documentation`  | `doc-smith`                       |
| `frontend`       | `frontend-forge`                  |
| `general`        | `clean-code`                      |
| `infrastructure` | `infra-sentry`                    |
| `localization`   | `locale-guard`                    |
| `observability`  | `signal-watch`                    |
| `source`         | `clean-code`                      |
| `tests`          | `test-pilot`                      |

The [routing-floor contract](../architecture/routing-floor.md) also defines a narrow dependency-bot route. Match the exact GitHub.com account ID, login and type for Dependabot (`49699333`, `dependabot[bot]`, `Bot`) or Renovate (`29139614`, `renovate[bot]`, `Bot`). Only these matches substitute `release-guard` and `supply-shield` for the area table. Conditions and effective policy still add mandatory agents. A `/review full` request restores normal area routing and retains those additions only when the requester has current write, maintain or admin permission and the repository ID, PR number and head all match. Names, labels and PR text are not bot authentication. The pure floor evaluator depends on its caller to authenticate these facts and does not by itself prove live routing integration.

## Shared context and workflow execution

Capture a consistent, authorized view of the reviewed head and share it across specialists without crossing tenant or run boundaries. Identify the captured diff and label file content as head-only or unavailable. Preserve unknown or partial context as such. Do not infer base content, complete symbol coverage, permission or an evidence level from absent data. The [shared context contract](../architecture/shared-pr-context.md) defines a bounded artifact with canonical bytes and a digest. Reject an artifact that exceeds the budget. Source access and auxiliary material must already be authorized by the caller.

Pin workflow, specialist manifests, context and model references for a run. A workflow can use sequential or parallel model turns, fresh or continued context, independent review, consensus, arbitration and bounded incremental re-review (CTR-REQ-004, CTR-REQ-045). The [workflow document](../architecture/workflow-document.md) requires a valid acyclic graph with one trigger and finish. A continued turn has one predecessor using the same provider, model and revision. Graph validity alone is neither authorization nor evidence that required stages ran. Resolve registry references, permissions, capabilities, work limits and budgets at admission and execution. A required stage that fails, times out, is cancelled or cannot run because a budget is exhausted yields a non-passing incomplete result.

Each specialist retains its role and attribution, even if calls are shared or work is fused. Expose status and each model step's context mode, findings, vote, latency and cost (CTR-REQ-010, CTR-REQ-024). Optional work can be bounded or stopped under effective policy without disguising missing required work. The [review worker](../architecture/review-worker.md) documents a bounded mock path and its limits. A positive prepared agent count does not establish completed execution or GitHub publication.

## Evidence and decisions

Every finding carries an evidence level and provenance that links it to its run and specialist. The decision engine evaluates findings deterministically against effective policy and actual required-work outcomes. A `model_inferred` finding does not block by default (CTR-REQ-025, CTR-REQ-051). Keep model votes, specialist decisions and native GitHub review events distinct (CTR-REQ-009). Where findings share a fingerprint, preserve their votes and provenance while presenting a reconciled item. Select an existing finding as the canonical item and keep its original severity. See [finding provenance](../architecture/finding-provenance.md).

The review must distinguish a blocking result, a non-blocking result and incomplete evidence or execution. An authorized override of a fail-closed incomplete state requires the permitted role and an audit record (CTR-REQ-030). An override is an explicit exception and must not be reported as a clean completed review. Observability must retain enough identity, stage outcomes and reasons to diagnose and recover failed work without leaking secrets.

## Safe publication

Before writing to GitHub, verify the destination, authorization, run identity and current head. Create valid diff-line suggestions only for positions that exist in the reviewed diff. Apply sanitization to model and tool output, including mentions, external images, non-allowlisted links and raw HTML. Respect the inline noise budget and fingerprint deduplication across later pushes (CTR-REQ-008, CTR-REQ-027, CTR-REQ-028). Ambiguous credential continuations in removed markup receive conservative redaction under [ADR 0011](../adr/0011-ambiguous-publication-credential-continuations.md). Preserve unrelated evidence when its boundary is established.

The accepted v1 decision is COMMENT reviews plus an aggregate check. Teams must configure the check as required if they want it to gate merging. Tenant configuration cannot enable automated APPROVE in v1. A later approval capability requires a new ADR and security review, as well as explicit organization opt-in, path scope, push dismissal or supersession and audit. This accepted decision governs over older general opt-in language (CTR-REQ-029, CTR-REQ-055). See [ADR 0003](../adr/0003-approve-capability.md). Repositories using merge queues also need the aggregate check on merge-group commits (CTR-REQ-022).

## Worked example

A pull request changes `docs/formatting.md` and carries a `copy-edit` label. The changed-area table selects `doc-smith`. In this example an organization rule mandates `policy-audit`, the base policy adds `locale-guard`, and a linked issue names `spec-trace`. The decision records all four selections and their reasons. A workflow pins the head and policy, executes required stages and retains each specialist's evidence. If `locale-guard` times out, evaluation records incomplete and the aggregate check cannot pass as a clean review.

Suppose a COMMENT write then times out after GitHub may have accepted it. The publisher keeps its pending per-write idempotency identity and queries authoritative publication state. If the comment exists it records completion without posting a duplicate. If absence is established and the same head and authorization remain valid, it can retry the same logical write. If the head has advanced or the outcome cannot be resolved, it does not blindly write or treat transport uncertainty as a completed review. Recovery continues with an observable pending or incomplete state. Use this scenario as an acceptance test for the integrated service.

[Product Spec v1.2](product-spec-v1.2-reconstructed.md) · [Requirement index](../../planning/requirements.md)
