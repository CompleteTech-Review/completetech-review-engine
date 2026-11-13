# Threat model (STRIDE): review app, planner app, sandbox, gateway and billing

<!-- ctr-key: CTR-E21-F02-T01 -->

- **Status: DRAFT.** This is a source-based threat inventory, not a security approval,
  accepted policy or evidence that a proposed mitigation works in production.
- **Tracking:** Refs #706 (`CTR-E21-F02-T01`); external penetration test #707.
  Neither acceptance criterion of #706 is satisfied by this document.
- **Baseline:** `main` `f60d034f9ad246d5248f16b130a706313aea6f96`, inspected on
  2026-11-13. This supersedes the draft's `1201f4d7` baseline. Open PRs are excluded.
- **Review:** independent human security review remains pending. Technical model reviews
  of this draft must record their exact head; they cannot substitute for that human gate.

## 1. Scope and authority

This inventory covers both GitHub Apps, API and dashboard, Temporal worker, review
pipeline, model gateway, proposed sandbox and egress, planner writes, Postgres tenancy,
billing, publication, and CI. The external penetration test and decisions on security
policy are separate work. No permission, deployment, ruleset or CODEOWNERS change is
made here.

The source requirements are `CTR-REQ-018` (tenant isolation, prompt-injection and
untrusted execution), `CTR-REQ-019` (phased rollout tests), `CTR-REQ-033` (isolated
execution without secrets), `CTR-REQ-034` (separate Apps), `CTR-REQ-038`
(version-bound planner approval), `CTR-REQ-039` (idempotent plan creation), and
`CTR-REQ-040` (created-object read-back and receipt verification), in
`planning/requirements.md`.
Spec v1.2 §§30–31 and the referenced figures are unavailable in this repository (#236).
Their content is **unverified**; this document does not reconstruct or quote it.

ADRs 0002 (providers) and 0003 (approve capability) remain **Proposed**. ADR 0007
is superseded by **Accepted** ADR 0010, a documented delegated engineering decision
for forced tenant RLS and checked service sessions; it is not a separate human
security approval.
ADRs 0008 and 0009 are **Accepted** and present on this baseline: AWS, Terraform and
Temporal Cloud were selected, as recorded in #268 and #437 and merged through #1053.
That decision is not a deployment. Region, budget, workload, availability target,
operations owner, Temporal authentication, payload encryption and vendor terms remain
subject to the prerequisites in those ADRs. No deployed control is inferred from them.

**Implemented** below means present in baseline source; **partial** means the stated
subset exists; **planned** means not integrated; **proposed** means a recommendation
without acceptance. Source symbols are used instead of line numbers so readers can
locate the exact baseline without ambiguous shifted references.

## 2. System and flows at the baseline

| Component       | Source                                                                         | Current behavior and limit                                                                                                                                                                                 |
| --------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API             | `apps/api/src/app.ts`, `webhook-ingress.ts`, `webhook-signature.ts`            | Health routes and bounded, signed review/planner webhook transport. Valid deliveries still return 503.                                                                                                     |
| Worker          | `apps/worker/src/worker.ts`, `activities.ts`, `workflows.ts`                   | Connects to Temporal's `default` namespace. `prepareReview` returns `agentCount: 0`; `completeReview` returns `incomplete` with `review_execution_not_configured`. It does not invoke the review pipeline. |
| Dashboard       | `apps/web/app/`                                                                | Pages without a live data source or login. Billing banner uses `connection()` and the startup guard validates billing mode.                                                                                |
| Review          | `packages/review/src/pipeline.ts`, `publisher.ts`                              | Separate fixture/heuristic mock pipeline, sanitizer, fingerprints and local dry-run publication. No live review publication.                                                                               |
| GitHub metadata | `packages/github-app/src/client.ts`, `cli.ts`                                  | Trusted-operator tool signs an App JWT and reads delivery metadata. No installation-token cache, redelivery or live review writes.                                                                         |
| Queue           | `packages/queue/src/index.ts`; `infra/terraform/modules/webhook-queue/`        | Bounded SQS adapter and Terraform source. Neither ingress nor worker calls the adapter. No deployed AWS queue is established by these files.                                                               |
| Database        | `packages/db/migrations/0001_*.sql` through `0022_*.sql`; `tenant-database.ts` | Forced tenant RLS, checked tenant-session factory and separate restricted global denial writer. API/worker callers, credentials and deployment remain unintegrated.                                        |
| Configuration   | `packages/config/src/index.ts`                                                 | Startup validation, redaction, separate webhook secrets, disabled billing and planner-write defaults.                                                                                                      |
| Local services  | `docker-compose.yml`                                                           | Development Postgres, Temporal and LocalStack; not the accepted production deployment.                                                                                                                     |

```mermaid
flowchart LR
  GH[GitHub webhooks] -->|signed transport; valid request returns 503| API[API]
  OP[Trusted local operator] --> META[App delivery metadata CLI]
  META -->|read-only metadata with App JWT| GH
  FIX[Local fixtures] --> MOCK[Mock review pipeline]
  MOCK --> OUT[Sanitized dry-run file]
  TEMP[Temporal workflow] --> PREP[Prepare: zero agents]
  PREP --> COMPLETE[Incomplete: execution not configured]
  API -. durable acceptance missing .-> QUEUE[SQS adapter]
  QUEUE -. consumer missing .-> TEMP
  TEMP -. pipeline invocation missing .-> MOCK
  MOCK -. live providers and sandbox missing .-> LIVE[Production review]
```

Solid arrows describe source behavior, not a demonstrated deployed end-to-end flow.
Dotted arrows are missing integration. The worker now truthfully reports an incomplete
review; its Temporal invocation can finish normally without executing review work or
persisting a review outcome. See [review-worker.md](review-worker.md).

### Webhook transport

`registerWebhookIngress` rejects unknown apps and unsupported methods before body
handling. Each app uses its own current/previous key, without cross-app fallback.
HMAC-SHA256 verifies the raw bytes using `timingSafeEqual`. No current key yields 503;
an invalid signature yields 401; a valid signature still yields 503 because durable
acceptance is missing (#292).

The body cap is 25,000,000 bytes. Only JSON and form content types and identity content
encoding are accepted. Admission limits are per app/client, 60 POSTs per minute, with a
bounded in-memory LRU. A separate connection-peer bound permits eight active requests
per process and four per peer; capacity exhaustion yields 503. A 30-second deadline
aborts the request socket.
The peer bound uses the socket address, while rate-limit identity uses Fastify's
`request.ip` and therefore depends on `TRUST_PROXY`. These are process-local engineering
bounds, not a measured distributed capacity or SLO. Runtime and image pins now use
Node 24.22.3; this version change does not establish deployed capacity. See `webhook-signatures.md` and
`webhook-ingress.md` in this directory.

### Model, publication and execution

`runMockReview` invokes `MockModelGateway` or `FixtureReviewGateway`, not a live provider.
`provider.ts` validates named declarative structured-output requests; offline adapter
contracts exist, but they are not live provider conformance. `renderDryRunPayload`
sanitizes text and asserts the composed body limit before `storeDryRunPayload` writes
locally. Required failed or incomplete work cannot pass through `fail_open`;
`mapWorkflowStateToCheck` resolves mandatory-affected work to `fail_closed`, and the publisher
keeps unexplained non-approved decisions non-passing. This is a mock-pipeline control,
not proof of persisted lifecycle handling. The API/worker does not connect this path to GitHub.

The fingerprint worker parses repository text without executing it. It is a Node worker
thread, not an OS sandbox. No microVM/gVisor runner, egress proxy, base-branch configuration
loader, planner write path, live billing integration or end-user authentication is
implemented at this baseline.

### Tenant database boundary

Migration `0022` enables and forces RLS on every current `tenant_id` table and the
`tenants` root. Paired permissive/restrictive policies compare a validated
transaction-local tenant UUID; missing or malformed context fails closed. The
`openTenantDatabase` factory checks role privileges and policy coverage on checkout,
resets pooled state, fixes search-path ordering and exposes a query facade only
for its callback lifetime. Cancellation or failure discards its owned connection.
Tenant-service credentials cannot access the separate global security audit table.

These controls reject superuser, `BYPASSRLS`, object-owner and other unsafe service
credentials; they do not constrain a PostgreSQL administrator who can change the
controls. SQL and tenant identity remain trusted server inputs: a deliberately
malicious callback can change its own custom PostgreSQL setting. Authentication
and authorization must resolve the tenant before calling the factory. API/worker
entrypoints do not yet create these pools, and pending authorization integrations
are excluded from this baseline. Production rollout must provision distinct
migration, tenant-service and global-audit credentials; no deployment or runtime
caller integration is inferred from the merged tests. See
[tenant-database.md](tenant-database.md) and
[ADR 0010](../adr/0010-enforced-tenant-database-sessions.md).

## 3. Assets and trust boundaries

| ID  | Boundary and assets                                | Current control                                                                          | Remaining gap                                                                                              |
| --- | -------------------------------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| B1  | Internet → review webhook; raw delivery and secret | Per-app HMAC, body/rate/concurrency/deadline bounds, fixed errors                        | Durable acceptance, replay handling, authenticated installation/tenant resolution                          |
| B2  | Internet → planner webhook; separate secret        | Same transport controls with separate planner keys                                       | Planner permission tests and durable acceptance                                                            |
| B3  | Browser → dashboard/API; user identity             | No login or sessions                                                                     | Authentication, deny-by-default authorization, audit                                                       |
| B4  | Application/operator → GitHub; App keys/JWT/tokens | Delivery-list CLI bounds key file, JWT lifetime, destination, response size and deadline | Installation tokens, permission evidence, rotation and service integration                                 |
| B5  | Worker → Temporal; workflow payloads               | Address-only connection, `default` namespace                                             | Accepted Cloud topology, TLS/auth, payload policy and deployment prerequisites                             |
| B6  | Pipeline → model/provider; code, prompts, keys     | Mock/fixture contract validation only                                                    | Live adapters, independent provenance, provider terms, BYOK isolation                                      |
| B7  | Repository/config → pipeline; untrusted file text  | Bounded fingerprint parser worker                                                        | Trusted base-branch policy loading and injection defenses                                                  |
| B8  | Sandbox → host/network; code and secrets           | No runner or proxy                                                                       | OS isolation, secret exclusion, egress allowlist and tests                                                 |
| B9  | Application → Postgres; tenant records/audit       | Forced tenant RLS, checked service sessions, composite FKs, append-only triggers         | Runtime caller identity/authorization, restricted deployment credentials and integrated cross-tenant tests |
| B10 | Planner → GitHub writes; approved draft            | `PLANNER_WRITES` defaults false; no write path                                           | Version-bound approval, idempotency, read-back verification                                                |
| B11 | Billing → provider/ledger; money/entitlements      | Disabled default, validated enum, ledger/payment schemas                                 | Verified webhooks, ordering, reconciliation, no-double-charge evidence                                     |
| B12 | Model/tool text → GitHub; findings/review bodies   | Sanitizer and size assertion in dry-run publisher                                        | Live publication, stale-head checks, adversarial regression coverage                                       |
| B13 | CI → registry/main; source/images/credentials      | SHA-pinned actions, PR checks, non-PR image publishing, protected main                   | Independent review enforcement and supply-chain operating evidence                                         |
| B14 | Runtime → telemetry; identifiers/secrets           | Config/logger redaction; mock telemetry omits content                                    | Deployed exporter/access/retention controls and integration tests                                          |
| B15 | API/worker → SQS; opaque delivery references       | Bounded reference schema, destination/deadline/retry validation                          | Durable record, atomic enqueue strategy, consumer idempotency, deployment and alarms                       |

GitHub private keys and webhook secrets remain operator/environment assets. The CLI
uses app-specific absolute key-file paths, requires a regular file of at most 16 KiB
and RSA ≥2048 bits, and exposes only delivery metadata. Its ten-second HTTP deadline
does not bound stalled remote-filesystem key reads. The Terraform queue module declares SQS-managed encryption, a source queue and DLQ,
restricted redrive source, deletion guards and a CloudWatch alarm action. These are
source-level settings; neither an applied deployment nor alarm delivery is established.
Installation tokens and BYOK keys are not implemented. Local evidence storage is not a tenant-authorized production
store. Database owners/superusers can bypass ordinary append-only trigger controls.
The unknown-tenant writer classifies driver failures with fixed messages and omits
raw errors and nested causes (`sanitizedAuditFailure`); this reduces error disclosure
but does not establish production authorization. The writer now separately rejects
privileged or over-granted global-audit credentials before writing; it requires a
distinct narrow credential and still has no production authorization caller.

## 4. STRIDE inventory

Each gap remains actionable work; a source-level guard alone does not establish
production mitigation. Issue state is a dated snapshot, not ongoing acceptance.

### Spoofing, tampering and repudiation

| ID   | Boundary   | Threat                                                         | Present control                                                                                                  | Gap and tracking                                                                                          |
| ---- | ---------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| S-01 | B1         | Forged/replayed webhook                                        | Raw HMAC, per-app keys (`verifyWebhookSignature`)                                                                | Replay/dedup and durable acceptance #244, #292; #291 is closed                                            |
| S-02 | B2         | Review identity impersonates planner                           | Separate planner secrets                                                                                         | External App permissions and tests #278, #756                                                             |
| S-03 | B1, B2     | Forwarded IP spoofs limiter identity                           | `TRUST_PROXY` false by default; socket peer for concurrency                                                      | Trusted ingress must replace forwarded headers; deployment/fairness #722                                  |
| S-04 | B3         | Unauthorized dashboard/planner access                          | No authenticated user path                                                                                       | Deny-by-default middleware and audited decisions #287, RBAC #198                                          |
| S-05 | B9         | Query omits tenant scope                                       | Forced RLS and `openTenantDatabase` bind validated transaction-local context; composite FKs constrain references | Trusted tenant resolution, caller integration and deployed-role verification remain; #311, #708, ADR 0010 |
| S-06 | B4         | Long-lived/over-scoped App access                              | Delivery CLI creates short-lived JWT, fixed GitHub.com endpoint and manual redirects                             | Installation-token caching #279; rotation #280; no proof of App grants                                    |
| S-07 | B10        | Planner exceeds approved draft                                 | Write path absent, flag defaults false                                                                           | Version-bound approval and verified idempotent writes E19-F09–F11                                         |
| S-08 | B9         | Fixture/migration tooling targets production                   | Fixture CLI checks local target and production mode (`assertLocalFixtureDatabase`)                               | Programmatic `loadBillingFixtures` trusts caller's Pool; #1044 isolates tests, not production access      |
| S-09 | B1, B2, B9 | Accepted action has no durable audit                           | No webhook accepted; role-grant audit triggers; unknown-tenant denial writer foundation                          | No production authorization caller; durable acceptance #292 and authorization #287                        |
| S-10 | B1, B2     | Shared GitHub sender falsely refused                           | Bounded per-process admission                                                                                    | Shared peer/IP fairness and fleet-level sizing remain unproven #722                                       |
| S-11 | B13        | Unreviewed source reaches main or PR gets publishing authority | PR checks, non-PR publish jobs, main ruleset                                                                     | Zero required platform approvals; second reviewer identity/ruleset #252, #751                             |
| S-12 | B15        | Forged/replayed reference causes wrong effect                  | Strict bounded `{version:1,id}` schema; canonical owned-client SQS endpoint                                      | Consumer must resolve trusted record, validate tenant and make effects idempotent #895, #292              |

### Information disclosure

| ID   | Boundary | Threat                                   | Present control                                                                                  | Gap and tracking                                                                       |
| ---- | -------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| I-01 | B1, B2   | Payload or secret echoed/logged          | Fixed ingress errors; logger header redaction                                                    | Unexpected error paths and deployment logging must preserve this boundary              |
| I-02 | B14      | Prompt/response exported to telemetry    | Mock telemetry records identifiers, counts and fixed error names (`telemetry.ts`, `pipeline.ts`) | Live exporter/access/retention verification E21-F06                                    |
| I-03 | B6       | Code sent to unapproved provider         | No live model calls                                                                              | Provider terms #856 and approved routing E06-F05                                       |
| I-04 | B6, B8   | BYOK crosses tenants or enters sandbox   | No BYOK path                                                                                     | Vault references #339, isolation tests #852                                            |
| I-05 | B9       | Cross-tenant disclosure                  | Forced tenant policies and checked session factory; composite FKs                                | Same runtime identity/caller/deployment gaps as S-05                                   |
| I-06 | B4       | Token or key leakage                     | CLI excludes keys/JWT from its fixed errors and metadata output                                  | Installation-token handling #279 and key rotation #280 remain absent                   |
| I-07 | B12      | Published credentials                    | Pattern-based `sanitizePublishedText`                                                            | Best-effort control, not complete secret detection; regression suites #891, #399       |
| I-08 | B13      | Secrets in build artifacts/logs          | SHA-pinned workflow source; non-PR publishing                                                    | Artifact contents and deployed log access are not audited by this document             |
| I-09 | B15, B9  | Bodies/secrets smuggled into queue/audit | Opaque reference schema; bounded allowlisted security-denial fields                              | Caller must not encode secrets into IDs; no production access grants or retention path |

### Denial of service and false completion

| ID   | Boundary    | Threat                                      | Present control                                                                                                                                                       | Gap and tracking                                                                                                                                                                                                            |
| ---- | ----------- | ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-01 | B1, B2      | Slow/large/frequent requests                | 25 MB cap, 60/minute rate limit, eight active/four per peer, 30-second lifetime                                                                                       | HMAC synchronous and body buffered; process-local limits need production sizing #722                                                                                                                                        |
| D-02 | B1, B5, B15 | Worker/queue outage loses accepted work     | API accepts nothing yet; SQS source foundation exists                                                                                                                 | Durable record/enqueue/consumer/retry integration #292, #895; chaos #710                                                                                                                                                    |
| D-03 | B9          | Tenant monopolizes resources                | Tenant factory has bounded acquisition/transactions/statements; denial writer has acquisition/query/lock bounds                                                       | No general per-tenant fairness or concurrency #722                                                                                                                                                                          |
| D-04 | B6          | Provider outage/runaway spend               | Mock-only path                                                                                                                                                        | Budget admission/runtime stops E14; incident tooling #717                                                                                                                                                                   |
| D-05 | B7          | Fingerprint parser stalls/fails host review | 100 files; 1 MiB/file including path; 8 MiB total; 10,000 specs; four concurrent extractions; five-second timer; 128 MiB old-generation cap                           | Fail-fast fifth extraction; no tenant fairness. Termination/scheduling can outlast timer. Worker shares host capabilities; no OS isolation. Failure throws and produces no review result or persisted failed run #722, #710 |
| D-06 | B5, B12     | Work reported completed without review      | Worker scaffold returns `incomplete` with an execution-not-configured reason; mock publisher keeps required failed/incomplete work non-passing even under `fail_open` | Execution, persisted lifecycle and timeout/cancel producers remain unintegrated; #342, #341. Merged #1060 and #1075 supply only the stated bounded controls                                                                 |

`fingerprint-worker.ts` also caps its AST walk at 100,000 nodes/depth 256 and each
anchor at 65,536 UTF-16 code units; host validates returned anchors. These are bounds,
not benchmarks. `extractAnchors` admits at most four operations per process, queues
none, and waits for worker termination before releasing a slot. The timer initiates
termination; it is not a hard wall-clock completion guarantee. Pipeline failure records
`review.run.failed`, marks the run counter failed/blocking, then rethrows. It does not
produce a persisted failure state.

### Elevation of privilege and unsafe publication

| ID   | Boundary | Threat                                          | Present control                                                                               | Gap and tracking                                                                                                                                                                    |
| ---- | -------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E-01 | B6, B7   | Injection fabricates trusted findings           | Declarative output validation; `model_inferred` cannot block under default policy             | Fixture schema lets output declare `source`, then `assignEvidenceLevel(spec.source)` trusts it. Live provenance must be platform-assigned; no live exploit claimed #853, #891, #399 |
| E-02 | B7, B8   | PR install/test code obtains host capabilities  | Parser does not execute repository text                                                       | No OS sandbox; microVM/gVisor, secret exclusion and fork-PR tool policy #364, #776, #367                                                                                            |
| E-03 | B7       | PR relaxes its own review policy                | No trusted configuration loader                                                               | Base-branch read and tighten-only policy E07-F03, E17-F01–F02                                                                                                                       |
| E-04 | B8       | Sandbox reaches host/internet                   | No runner/proxy                                                                               | Egress allowlist #365 and isolation suite #776                                                                                                                                      |
| E-05 | B9       | Role change grants unaudited access             | Append-only role-grant audit (`0020_role_model.sql`)                                          | Permission grant matrix and authorization absent; #287                                                                                                                              |
| E-06 | B10      | Planner acquires code/review/check write rights | Separate webhook keys only                                                                    | External App grants not established by source; permission tests #278                                                                                                                |
| E-07 | B2, B4   | Review App acquires planner rights              | CLI selects explicit app-specific key configuration; no fallback                              | External App grants and registration not proven; #756                                                                                                                               |
| E-08 | B11      | Misconfiguration enables live billing           | Billing enum validation, default disabled, web startup guard                                  | Live channel authorization/admission not implemented E20-F03                                                                                                                        |
| B-01 | B11      | Duplicate/out-of-order billing charges          | Ledger/payment schema foundations                                                             | No payment integration or end-to-end no-double-charge evidence E20-F03, E20-F07                                                                                                     |
| P-01 | B12      | Markdown/HTML/mentions/links abuse              | Sanitizer removes markup/URL forms, escapes HTML/Markdown and neutralizes mentions; caps text | Patterns are best-effort; no universal link allowlist; adversarial tests #891, #399                                                                                                 |
| P-02 | B12      | Oversized/stale live review                     | `assertReviewBodyWithinLimit` in dry-run renderer                                             | Live publisher must preserve cap and recheck head; #403 and publishing work remain open                                                                                             |

## 5. Proposed next mitigations and acceptance evidence

The following are recommendations, not approved changes to policy:

1. Integrate signed ingress with a durable record and queue, with replay-safe consumer
   effects and tenant resolution. Demonstrate crash/retry/poison-message handling before
   returning success (#292, #895).
2. Connect worker execution to the review pipeline and persisted truthful terminal
   states. Prove required failures, timeouts and cancellation cannot pass (#342).
3. Connect identity and deny-by-default authorization to the merged checked tenant
   sessions and separate global-audit credentials. Preserve the forced policies and
   exercise integrated negative tenant/access tests, including unknown-tenant audit
   failures (#287, #311, #708).
4. Keep live providers and untrusted execution behind their provider-term, provenance,
   budget, isolation and egress gates. Use actual services where fixtures cannot prove
   the outcome (#856, #853, #364, #365, #776).
5. Demonstrate version-bound planner approval, write read-back, live publication stale
   heads, and billing no-double-charge scenarios before enabling those paths.
6. Obtain the independent human security review, track every finding and link its exact
   reviewed SHA. Do not close #706 or treat this inventory as penetration-test evidence.

## 6. Review provenance and verification limits

The #706 comments [6615782599](https://github.com/CompleteTech-Review/completetech-review-engine/issues/706#issuecomment-6615782599)
and [6767326962](https://github.com/CompleteTech-Review/completetech-review-engine/issues/706#issuecomment-6767326962)
require independent human security review and authorize draft preparation only. Both
comments were re-read on 2026-11-13; neither records that review. The issue remains open.
The current user authorization permits a bounded documentation PR after technical
review and validation; it does not supply the missing human security review or
satisfy either #706 acceptance criterion.

Historical records are not current acceptance. The previous draft recorded missing
pre-merge review pairs for #1047 and #1048, and model-review claims for #1044 from
[the #313 closure comment](https://github.com/CompleteTech-Review/completetech-review-engine/issues/313#issuecomment-6783287291).
Those reports are preserved as provenance, not independently revalidated review evidence.
#1052's fingerprint-test fix is now merged; that cannot repair an earlier review gap
retroactively. New exact-head reviews are needed for current changes.

| Acceptance item                                   | State                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------- |
| Every trust boundary has mitigations              | Not satisfied: multiple boundaries still have only planned controls |
| Independent human security reviewer/name/date/SHA | Pending; none established by the inspected #706 discussion          |
| Findings and human disposition                    | Pending                                                             |
| Two independent technical reviews of this draft   | Coordinator records on the PR at its final exact head               |
| External penetration test                         | Separate open issue #707; not performed here                        |

This refresh reads baseline source and the cited architecture/operations documents.
It does not prove live GitHub App permissions, provider behavior, AWS deployment,
Temporal Cloud authentication, attack resistance or production SLOs. Local checks and
exact outcomes belong in the PR evidence. A passing repository test suite does not
close the integration gaps in this inventory. The current test tooling passes the
required database-test flags through Turbo and checks that `btree_gist` exists in
`public` before database fixtures start. These improve validation reliability; they
do not themselves prove runtime tenant isolation. Migration `0022` and the checked
service factories provide separate source-level RLS controls, tested with restricted
PostgreSQL logins. Test executions without a
configured database still require explicit reporting of conditional skips.

The checked-in ruleset has zero required approvals, no code-owner review requirement
and no bypass actors. Live protection inspection is coordinator-owned; this document
does not claim to have revalidated it. `readiness-sync.yml` has issue-write permission
on schedule/manual dispatch, not PRs; scheduled runs remain observe-only unless
`READINESS_SYNC_APPLY` is true. Its version-pinned PyYAML install is not hash-pinned;
this is recorded for reviewer attention, not asserted as a vulnerability.

## 7. Change control and rollback

This refresh changes only the draft document. Revert its commit to roll it back.
Before future use, refresh the baseline, re-read the actual controls and issue states,
and record independent review at that exact head. Do not infer security acceptance
from a closed component issue, merged source, or this document's existence.
