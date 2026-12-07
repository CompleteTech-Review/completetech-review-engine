# Platform threat model (STRIDE)

<!-- ctr-key: CTR-E21-F02-T01 -->

Assessment for [#706](https://github.com/CompleteTech-Review/completetech-review-engine/issues/706),
CTR-REQ-018 and CTR-REQ-019. Source baseline: main commit
`3a50164d8c49ad617404ca2044ae15e21e90e24d`, tree
`9db1589a029d455878d6fe284713b8a2d7dea653`, inspected 2026-11-18.
This is a bounded repository assessment, not deployment approval or a penetration
test. The [replacement engineering contract](../spec/replacement-contract-v1.md)
supplies the authority boundary. Original Product Spec v1.2 §§30/31 and figures
remain unavailable under #236; this document does not certify their conformance.

## Scope, evidence and assumptions

“Both apps” means the separate **review and planner GitHub Apps**. This model also
covers the web frontend, API/identity service, worker, sandbox design, provider
gateway, planner comments and future writes, database, evidence, billing and CI.
Each boundary below has a threat, a source-backed mitigation or explicit
containment, verification targets, and a residual obligation. An unimplemented
boundary is not made safe by describing its desired controls.

Evidence levels used here:

- **Component:** implemented library or schema control, dependent on a trusted
  caller and correct composition. It is not an end-to-end product guarantee.
- **Owned runtime:** a configured command/service path with owned PostgreSQL,
  loopback protocol or emulated-service tests in the repository. Those tests can
  exercise real local I/O without proving live GitHub, AWS or vendor behavior.
- **Unwired/design:** integrated behavior or isolation technology is absent from
  this baseline. Keep the affected capability unavailable pending validation.
- **Production:** registered credentials, deployed roles, real isolation, external
  permissions and operational assurance. No such assurance is established here.

Test links identify relevant cases to inspect or execute; **this documentation
assessment did not execute those suites**. A file's presence, an optional skipped
suite or a static workflow definition is not a passing result. Some linked
runbooks retain preparation-era “pending” statements; use exact-head CI and review
records to determine historical execution, not those statements alone. A past
passing owned-service run still cannot establish production assurance.

Trusted computing base: reviewed service code, correctly provisioned distinct
runtime roles, operator configuration, secret/key services, CI/release owners and
the selected hosting platform. A malicious database owner or host administrator
can defeat application controls; that risk requires operational separation and
audit. A tenant identifier, repository name, model response, webhook payload or
queue message is never independently sufficient authority.

## Assets, principals and data flows

| Asset                                                                 | Allowed principal/purpose                                            | Security consequence of loss                                              |
| --------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| App signing keys, installation tokens, OAuth tokens, session keys     | Distinct App adapters, identity server and authorized operators      | Impersonation, repository writes, tenant access                           |
| Repository captures, base policy, custom instructions and findings    | Authorized tenant/run services; untrusted as executable instructions | Source disclosure, policy bypass, false review result                     |
| Model credentials, activation reviews and model-use grants            | Tenant-bound registry and trusted provider adapter                   | Cross-tenant inference, secret disclosure, unapproved cost/data transfer  |
| Inbox/outbox, workflow identities, execution and publication receipts | Restricted ingress, queue, worker and publication services           | Replay, lost work, duplicate effects, fabricated completion               |
| Tenant records, membership and scoped audit history                   | Checked tenant sessions; separately provisioned administration       | Cross-tenant disclosure or elevation                                      |
| Unknown-tenant denial log and routing projections                     | Separate narrowly checked global capabilities                        | Identity leakage, forged authority, denial of service                     |
| Evidence plaintext, ciphertext, keys and bearer download URLs         | Authorized binding, evidence operator and key/object stores          | Evidence substitution or cross-tenant source disclosure                   |
| Billing channel, entitlements, reservations, usage and settlements    | Future authenticated billing callers and restricted ledger writers   | Double charge, overspend, altered balances or payment data leakage        |
| Build inputs, images, attestations and release authority              | Maintainers, restricted CI jobs and authorized publishers            | Persistent compromise of every runtime boundary                           |
| Redacted response fixtures and retained request/shape metadata        | Caller-authorized tenant capture/replay with private local storage   | Private prompt inference, cross-tenant replay or unapproved provider cost |
| Developer feedback and per-agent precision observations               | Verified publication bindings and caller-authorized feedback actors  | Forged verdicts, cross-run attribution or misleading evaluation gates     |

Attacker principals include anonymous HTTP clients, a member of another tenant,
a contributor controlling a PR or comment, a compromised provider/tool output,
a stolen user session/App credential, a replaying queue consumer and a malicious
dependency or build input. GitHub and payment/provider services are external
principals whose messages still require authentication, bounds and scope checks.

| Boundary | Flow crossing authority domains                                    | Entry points / deployment status                                                   |
| -------- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------- |
| B01      | Browser → web/API → GitHub user identity                           | Public shell; separately configured identity login/callback/session/review reads   |
| B02      | GitHub sender → review/planner webhook ingress                     | Two signed HTTP routes → durable local-reference acceptance                        |
| B03      | Operator/App identity → installation/repository capability         | App JWT, scoped token minting and installation reconciliation                      |
| B04      | Inbox/outbox → SQS → consumer → Temporal worker                    | Opaque reference, checked routing, immutable handoff and mock execution            |
| B05      | PR/base repository content → configuration/policy/model context    | Capture, pinned base reader, policy decoder and finding admission                  |
| B06      | Repository code → guest → sandbox host/control plane               | Selected Firecracker architecture; no implemented guest runner here                |
| B07      | Tenant/model selection → credential resolver → external inference  | Registry/operator composition and bounded provider adapter                         |
| B08      | Findings/policy → authenticated GitHub check/review writes         | Dry-run composer, check lifecycle/client and process-local write queue             |
| B09      | Planner comment → live actor authority → reply/draft approval      | Planner operator/processor and comment-only client; object writes absent           |
| B10      | Service tenant context → pooled PostgreSQL                         | Checked tenant factory and forced RLS                                              |
| B11      | Unresolved actor → global security audit                           | Separate restricted denial writer; no public audit reader                          |
| B12      | Tool output → encrypted evidence → capability download             | Trusted-profile operator runtime; product authorization integration absent         |
| B13      | Payment service/customer action → billing/ledger → usage admission | Disabled billing shell and schema/fixture controls; live payment runtime absent    |
| B14      | Runtime data → logs/traces/metrics                                 | Redacted configuration, fixed errors and projected telemetry                       |
| B15      | Contributor/dependency → CI → image/release/deployment             | Repository gates and explicit image-publication policy                             |
| B16      | Grafana/direct SQL → tenant-pinned dashboard reader                | Administrator-provisioned per-tenant datasource; separate from application factory |
| B17      | Provider response → private fixture file → mock replay             | Explicit recorder library; no automatic runtime or operator recording              |
| B18      | Developer observations → finding feedback → precision scoring      | Pure mapping/scoring libraries; authenticated ingestion and persistence unwired    |

STRIDE notation: **S** spoofing, **T** tampering, **R** repudiation, **I** information
disclosure, **D** denial of service, **E** elevation of privilege. Threats below
name the material categories; the classification is not a claim that other
attack variants are impossible. “High” means a credible path to unauthorized
access/effects or a missing control that blocks activating the affected feature.
“Moderate” means bounded exposure with a remaining composition/operational duty;
these are engineering priorities, not measured probabilities or CVSS scores.

## Boundary analysis

### B01 — Browser, web/API and human identity (S/T/R/I/D/E; high)

A forged role header, OAuth callback replay, stolen cookie or repository selector
could turn a public request into another tenant's read or a privileged action.
[Authorization](../../apps/api/src/authorization.ts) denies unclassified/protected
routes without verified authority and a committed audit decision. Public health
and signed-webhook exemptions are explicit. [Identity service](../../apps/api/src/identity-service.ts),
[crypto](../../apps/api/src/identity-crypto.ts) and
[configuration](../../apps/api/src/identity-config.ts) implement browser-bound
single-use state/PKCE, authenticated encrypted session/token context, expiry,
current membership and GitHub identity checks, exact origin/CSRF logout and
private configuration loading. Repository reads additionally require the active
App-qualified binding and live read permission. Authorization work is bounded;
a resolver that ignores cancellation retains its slot instead of freeing capacity
while still running.

Verification targets: [authorization integration](../../apps/api/test/authorization-integration.test.ts),
[identity integration](../../apps/api/test/identity-integration.test.ts),
[repository authorization](../../apps/api/test/identity-repository-authorization.test.ts),
[crypto](../../apps/api/test/identity-crypto.test.ts) and
[entrypoint](../../apps/api/test/identity-entrypoint.test.ts).
Residual: the ordinary API has no default user resolver; the web app is a shell,
not proof that all dashboard operations use the identity server. Read permission
does not grant review execution, planner writes or billing mutation. Registered
OAuth settings, real HTTPS/Secure-cookie behavior, role provisioning, revocation
coverage and every sensitive endpoint remain #287 acceptance obligations. Use
the [identity topology contract](../architecture/github-user-sessions.md), not
client-supplied tenant or grant fields.

### B02 — Signed webhook ingress (S/T/R/D/E; high)

An attacker can forge a delivery, use one App's secret on the other route, replay
an ID, overwhelm body buffers or obtain success before work is durable.
[Signature verification](../../apps/api/src/webhook-signature.ts) uses exact raw
bytes, SHA-256 HMAC and constant-time digest comparison with separate App-specific
current/previous secrets. [Ingress](../../apps/api/src/webhook-ingress.ts) bounds
body reading, admission, waiting and lifetime. [Acceptance](../../apps/api/src/webhook-acceptance.ts)
and [inbox](../../packages/db/src/webhook-inbox.ts) bind trusted App/installation
mapping to immutable delivery and outbox identity. `202` requires committed
acceptance and confirmed queue dispatch; an unconfigured adapter returns `503`.
Signatures authenticate the transport, not the actor's command permission.

Verification targets: [signature ingress](../../apps/api/test/webhook-signature-ingress.test.ts),
[bounds](../../apps/api/test/webhook-bounds.test.ts),
[admission queue](../../apps/api/test/webhook-admission-queue.test.ts) and
[durable integration](../../apps/api/test/durable-ingress.integration.test.ts).
Residual: secret theft permits authentic-looking traffic; rotation and current
binding checks remain essential. The [durable ingress contract](../architecture/durable-webhook-ingress.md)
restricts activation to a local reference; AWS deployment/alerts and restart
durability remain #895. Fixed synthetic load is not production capacity or proof
against simultaneous maximum-size adversarial JSON amplification.

### B03 — Separate Apps and installation authority (S/T/R/I/D/E; high)

Confusing the review App with the planner App, reusing a broader cached token, or
trusting a renamed/transferred repository can escalate a review into planning or
code writes; unattributed token minting or installation changes also create
**repudiation** disputes over which App initiated a repository action, and
unbounded token-minting or reconciliation loops can exhaust GitHub API rate
limits (**denial of service**). [App authentication](../../packages/github-app/src/app-auth.ts),
[installation client](../../packages/github-app/src/installation-client.ts),
[token cache](../../packages/github-app/src/token-cache.ts),
[check client](../../packages/github-app/src/check-client.ts) and
[planner client](../../packages/github-app/src/planner-client.ts) implement fixed
GitHub destinations, App identity and repository-scoped capability checks, while
scoped token caching bounds repeated token minting.
The check client requests checks write; the planner comment client requests issues
write/metadata read. Their limited source surfaces do not establish the complete
registered App grants. [Installation reconciliation](../../packages/installations/src/runtime.ts)
uses an administrator-owned control capability for one preexisting binding and
fresh bounded acquisition; it cannot bootstrap a tenant from an arbitrary delivery.

Verification targets: [token cache](../../packages/github-app/test/token-cache.test.ts),
[installation client](../../packages/github-app/test/installation-client.test.ts),
[planner client](../../packages/github-app/test/planner-client.test.ts) and
[lifecycle service roundtrip](../../packages/installations/test/service-roundtrip.test.ts).
Residual: review must have no issue/milestone/Project writes, and planner must have
no code/review/check writes. Actual forbidden-write tests against registered Apps
are separate #756/#278 obligations. Current-binding reconciliation does not
forcibly cancel already dispatched remote work, and live cross-process GitHub
rate-limit exhaustion plus durable per-App token-mint/action audit attribution
remain operational residuals. Protect App keys, independently
provision roles and complete lifecycle producers per
[installation lifecycle](../architecture/installation-lifecycle.md).

### B04 — Durable queue and worker (S/T/R/I/D/E; high)

A forged queue body, duplicate delivery, stale lease or ambiguous workflow start
could route another tenant's source, duplicate effects or acknowledge unfinished
work. [Ingress metadata](../../packages/db/src/ingress-metadata.ts) separates
read-only routing from payload authority. [Queue orchestrator](../../apps/worker/src/queue-orchestrator.ts),
[handoff persistence](../../packages/db/src/workflow-handoff.ts) and
[Temporal handoff](../../apps/worker/src/temporal-handoff.ts) validate retained
delivery/binding state, persist deterministic workflow identity before starting,
and verify the Started event before acknowledging. Epoch/lease checks reject stale
owners. [Mock execution](../../apps/worker/src/mock-execution.ts) persists execution
receipt and terminal state; an unconfigured worker reports non-execution rather
than passing a zero-work run. Temporal histories carry references/status, not source.

Verification targets: [queue orchestrator](../../apps/worker/test/queue-orchestrator.test.ts),
[queue/Temporal integration](../../apps/worker/test/queue-temporal.integration.test.ts),
[handoff integration](../../packages/db/test/workflow-handoff.integration.test.ts)
and [persisted mock](../../apps/worker/test/persisted-mock.integration.test.ts).
Residual: at-least-once transport requires domain effect idempotency; queue receipt
does not prove completed review or publication. [Local reference](../operations/queue-temporal-reference.md)
refuses planner work and does not prove Temporal Cloud, queue durability across
restart, tenant fairness under production load or live GitHub writes. Preserve
uncertain-start history; never create a fresh workflow merely to escape uncertainty.
Integrated product gates #341/#256 and durable deployment #895 remain separate.

### B05 — Untrusted source, policy and prompt content (T/I/D/E; high)

A PR can propose weaker policy, hide provenance, embed instructions to disclose
secrets, or claim a model finding came from a trusted tool.
[Pinned base reader](../../packages/github-app/src/base-config.ts) resolves the
fixed policy path at a supplied immutable base SHA, validates Git blob identity
and rejects unsupported/symlinked representations. [Policy resolution](../../packages/core/src/policy-resolution.ts)
rejects relaxation of earlier mandatory constraints; this does not itself choose
strong platform defaults. [Run-binding schema](../../packages/db/migrations/0046_base_config_binding.sql)
checks same-tenant/repository capture and base provenance, but cannot prove a remote
fetch or canonicalization. [Custom-instruction assessment](../../packages/core/src/custom-instructions.ts)
is a bounded pattern detector, not an injection firewall. The
[fixture gateway](../../packages/review/src/fixture-gateway.ts) schema-validates
findings and treats provider claims as `model_inferred`, without tool authority.

The [changed-area store](../../packages/db/src/change-area-store.ts) derives paths
from the run's own retained-provenance snapshot, rejecting legacy captures without
that provenance. [Migration 0047](../../packages/db/migrations/0047_review_run_change_areas.sql)
binds the immutable classification to the exact run/snapshot/head/tenant tuple
under forced RLS, preventing snapshot rebinding and conflicting replay.
[Supported admission](../../apps/worker/src/admit-snapshot.ts) returns only after
classification commits; failure leaves recoverable durable admission state without
handoff through that service. [Store tests](../../packages/db/test/change-area-store.pg.test.ts)
and [admission tests](../../apps/worker/test/admit-snapshot.test.ts) target those
boundaries. The [path taxonomy](../architecture/changed-areas.md) does not prove
remote source authenticity, content-sensitive routing or sandbox safety; callers
bypassing the supported service need their own admission gate.

Verification targets: [base reader](../../packages/github-app/test/base-config.test.ts),
[run binding](../../packages/db/test/base-config-binding.pg.test.ts),
[policy tightening](../../packages/core/test/policy-resolution.test.ts),
[instruction assessment](../../packages/core/test/custom-instructions.test.ts) and
[fixture gateway](../../packages/review/test/fixture-gateway.test.ts).
Residual: caller admission must establish freshness and the actual base; PR-head
configuration is not policy authority. Base-reader/parser/store/run composition
remains separate #346/#619 work at this baseline. The detector misses obfuscation
and can flag benign quotations. Keep untrusted text out of credential/tool and
policy authority; absence of a finding is no assurance of safe instructions.

### B06 — Untrusted execution and sandbox host (S/T/R/I/D/E; high, activation blocker)

Repository tests, installers and tools can escape a guest, read credentials,
contact metadata services, exhaust CPU/disk/memory or attack other tenants. A
compromised guest or untrusted tool can also **spoof** tool results or
impersonate control-plane/host attestations (claiming `executed` provenance
without genuine host-controlled isolation), and without cryptographic binding of
sandbox outputs to exact `run_id`, host identity, immutable guest-image digest
and repository snapshot SHA, operators and tenants cannot refute **repudiation**
of which isolated guest image produced a reported tool result (directly
underpinning B12's operator-attestation gap).
[ADR 0008](../adr/0008-hosting-platform-and-iac.md) selects separate bare-metal
hosts, Firecracker/KVM with jailer/seccomp, restricted egress, no application
secrets in guests and bounded resources. These are design requirements, **not
implemented isolation evidence**. The
[bounded mock stage](../../packages/review/src/bounded-mock-stage.ts) runs a fixed
heuristic in an owned worker thread, treating source as data and accepting no
caller-supplied command. A worker thread is not an untrusted-code sandbox.

Containment now: do not enable repository-controlled execution through these mock
paths. Verification before activation must run the selected isolation technology
on disposable owned hosts: host/guest filesystem and secret probes, cross-guest
access, metadata/network egress, fork/resource exhaustion, timeout teardown,
host patch/recovery checks, and **pre-activation** host-side authentication plus
signed/immutable binding of guest outputs to run, host, snapshot and guest-image
identity so spoofed or unattributable tool outputs are rejected. No existing
repository test is claimed to prove this.
Residual ownership: sandbox/operations under #271; credential separation and
no-sandbox-mount outcomes under #339/#852. The independent external assessment
#707 is additional assurance, not a substitute for implementing the runner.

### B07 — Gateway, registry and external provider (S/T/R/I/D/E; high)

A tenant may substitute another credential, point inference at an attacker,
reuse revoked approval, lie about independence/capability, spend without limits
or **repudiate** which model, approval version or token/cost expenditure occurred
on a disputed external dispatch.
[Registry runtime](../../packages/model-registry/src/runtime.ts) checks exact
tenant/model/connection versions, enablement, health, fingerprint, capabilities
and current activation review before credential resolution and again before
dispatch. [Provider transport](../../packages/provider-runtime/src/transport.ts)
uses a fixed HTTPS destination, no redirect, bounded requests/responses/SSE and a
single operation deadline. [Anthropic adapter](../../packages/provider-runtime/src/anthropic.ts)
requires trusted reauthorization before network requests; normalized errors omit
raw prompt/vendor diagnostics. Credentials arrive through trusted resolver ports,
not model messages. See [registry contract](../architecture/model-registry.md).

Verification targets: [registry runtime](../../packages/model-registry/test/runtime.test.ts),
[registry operator integration](../../packages/model-registry/test/operator-integration.test.ts),
[transport](../../packages/provider-runtime/test/transport.test.ts) and
[protocol](../../packages/provider-runtime/test/anthropic-protocol.test.ts).
Residual: an approved row is not legal approval, live conformance, correct vault
policy, token-cost accounting or provider retention assurance. There is currently
no durable, tenant-attributed dispatch receipt binding each external provider
call to its exact model, connection/approval version, request time and token/cost
usage; that repudiation gap remains an explicit residual alongside B13's unproven
reservation-before-spend control. The provider port
has no tool-call representation; model output must never create one implicitly.
Default review inference remains mock; live product routing and financial
admission require composition. Keep #320, #325/#326/#856 and #339/#852 scoped to
their remaining integration/live obligations; ADR 0012 authorizes source work,
not launch. Rechecks cannot make a revocation atomic with a remote request already
sent. Tenant concurrency and cost caps must also cover retries.
The [model-use grant schema](../architecture/model-use-grant-schema.md) and
[catalog seam](../../apps/api/src/model-registry-catalog.ts) are prerequisites,
not a registered authenticated catalog route or complete per-actor invocation
authorization. Trusted grant mutation and session/RBAC composition remain required.

### B08 — Publication and GitHub write scheduling (S/T/R/I/D/E; high)

Malicious findings can leak secrets through Markdown, trigger mentions/links,
spoof a successful check, publish stale-head output or repeat writes after an
unknown response. [Sanitizer](../../packages/core/src/sanitize.ts) and
[publisher](../../packages/review/src/publisher.ts) redact bounded credential
patterns, remove active destinations/markup, neutralize mentions and cap composed
output. [Check lifecycle](../../packages/review/src/check-run.ts) validates
identity and legal transitions. The scoped check client validates responses and
uses the shared process-local [write queue](../../packages/github-app/src/write-queue.ts)
for mutative requests; buckets, serial dispatch, bounded waiting and cancellation
before dispatch reduce abuse. [Publication schema](../../packages/db/migrations/0015_publication_hardening.sql)
adds durable identity/state constraints.

Verification targets: [sanitizer](../../packages/core/test/sanitize.test.ts),
[pipeline](../../packages/review/test/pipeline.test.ts),
[check lifecycle](../../packages/review/test/check-run.test.ts),
[check client](../../packages/github-app/test/check-client.test.ts),
[queue integration](../../packages/github-app/test/check-client-queue.test.ts) and
[write queue](../../packages/github-app/test/write-queue.test.ts).
Residual: check-client availability is not a worker-to-publication integration.
Transport validation is not sanitization or authorization; trusted callers must
compose policy, exact current-head checks, durable replay/read-back and safe output.
The composer defaults to COMMENT; approval requires the separately constrained
policy. Regex redaction cannot detect every secret. The queue is in-memory and
per process, so restart/multiple writers and planner writes are not a shared
durable rate-limit guarantee (#400). Failed/uncertain POSTs cannot be retried as
new effects merely because a local request timed out (#341/#256).

### B09 — Planner comments, approvals and future object writes (S/T/R/I/D/E; high)

A stale comment, forged author permission, edited draft or replay could authorize
unapproved issues/Projects or duplicate a reply; planner replies, previews or
dry-run receipts could also **disclose** private or cross-repository content,
secrets or sensitive draft text into public issue threads.
[Planner runtime](../../packages/planner/src/runtime.ts)
reparses stored signed delivery bytes, checks current binding, reads the live
comment/issue and current repository permission, and binds preview authorization
to exact version/hash. [Planner store](../../packages/db/src/planner-store.ts)
uses observation fences, session locks, freshness checks, immutable decisions and
durable send intent. The comment client checks App-owned marker/body read-back;
uncertain sends are reconciled, not blindly repeated. Configuration supports only
`plannerWrites:false`: manual previews are explicitly unverified, `/write`
produces a dry-run receipt (never plan-object creation), and current reply bodies
are fixed templates carrying only draft version, SHA-256 digest and
item/requirement counts without echoing raw draft body text.

Verification targets: [runtime](../../packages/planner/test/runtime.test.ts),
[store](../../packages/db/test/planner-store.test.ts),
[command candidates](../../packages/db/test/planner-command-candidate.test.ts) and
[owned service integration](../../packages/planner/test/planner-service.integration.test.ts).
Residual: the approved preview is not a generated, independently verified draft.
**Sanitizer gap:** `packages/planner` does **not** invoke B08's
`sanitizePublishedText` (comment bodies rely solely on fixed templates today).
Before activating non-template planner replies, interview summaries, preview
excerpts or issue/Project object creation, callers must compose B08 publication
sanitization and strict tenant/repository scope isolation so private or
cross-repo content and credentials cannot echo into public comments or receipts.
Even under fixed templates, draft version/hash and item counts posted on public
issues remain bounded metadata disclosures that depend on repository-binding
checks. Future write saga must separately authorize the exact verified version
and read back every created object; #844 remains a trace for that broader
authority boundary. Shared-queue planner composition, interview regeneration and
actual object writes remain distinct from comment-only runtime acceptance. A
revocation after the final check may race an already dispatched comment POST.
Preserve uncertain receipts even if they block later edits; never erase them to
force retry.

### B10 — Tenant database and administrative authority (S/T/I/D/E; high)

A forged tenant setting, pooled-session residue, owner credential, unsafe view or
cross-schema grant can bypass tenant isolation.
[Tenant factory](../../packages/db/src/tenant-database.ts) checks actual privileges
and forced-policy coverage at checkout, owns transaction-local binding and fixed
search path, clears session state, limits acquisition/statements/transactions and
discards unsafe connections. [RLS migration](../../packages/db/migrations/0022_tenant_row_security.sql)
forces policies on tenant tables; tenant-qualified references prevent mismatched
relationships. Migration/admin, tenant, global audit and routing credentials are
distinct capabilities, not interchangeable URL strings.

Verification targets: [tenant RLS](../../packages/db/test/tenant-rls.test.ts),
[database import boundary](../../packages/db/test/database-boundary.test.ts) and
[authorization audit](../../packages/db/test/authorization-audit.test.ts).
Residual: trusted application code chooses the verified tenant and SQL; the factory
does not sandbox malicious application code changing its own setting. Owners can
alter schema/triggers; deployment role verification and secret access remain
required. An ambiguous COMMIT needs idempotent retry, not assumed rollback. Future
tables/grants need coverage checks; preserve isolation and repair forward rather
than rolling back by disabling RLS. See [tenant contract](../architecture/tenant-database.md).

### B11 — Global audit outside tenant scope (S/T/R/I/D/E; high)

Inventing a tenant for an unknown actor, inserting arbitrary sensitive payloads or
using an overprivileged global writer can corrupt evidence or expose all tenants.
[Security writer](../../packages/db/src/security-audit.ts) and
[role checks](../../packages/db/src/security-audit-role.ts) restrict records to
bounded denial fields and independently committed stable-UUID retries. Conflicting
payload reuse fails. Separate restricted credentials, append-only guards, fixed
errors and bounded pool/statement operations constrain the global capability.
Authorization fails closed if audit cannot confirm commit; tenant-resolved
decisions use the tenant writer instead.

Verification targets: [security audit](../../packages/db/test/security-audit.test.ts)
and [authorization integration](../../apps/api/test/authorization-integration.test.ts).
Residual: audit success records a decision, not business-effect success. An audit
outage intentionally denies protected operations. Administrators can bypass
append-only controls; operator reading, retention and crash durability require
separate governance. Webhook signature rejection is not integrated into this
unknown-tenant writer. See [audit contract](../architecture/security-audit.md).

### B12 — Evidence artifacts and download capabilities (S/T/R/I/D/E; high)

An attacker can forge tool provenance, replace ciphertext, substitute a tenant/head,
abuse parser input or leak a signed URL. [Evidence runtime](../../packages/evidence/src/runtime.ts)
requires trusted binding/provenance, bounded normalization, immutable pending
metadata, conditional object creation and read-back before ready. The
[envelope](../../packages/evidence/src/envelope.ts) authenticates tenant/run/head/
artifact/digest/expiry context with AES-GCM and wrapped keys. Signed downloads
are short-lived bearer capabilities bound to metadata/ciphertext; the
[HTTP handler](../../packages/evidence/src/download-http.ts) fixes the authorized
profile, applies no-store/no-referrer and bounds concurrent responses/deadline.

The [JSON adapters](../architecture/json-normalizer.md) separately bound ESLint
and Vitest report structure, counters, paths, diagnostics and decoded duplicate
keys. Their `executed` origin is an independent trusted-caller attestation, never
authority acquired from successfully parsing report bytes or an uploader's
claim. Unverified origins stay advisory. These pure adapters return normalized
payloads; `EvidenceRuntime.ingest` remains SARIF-only. They do not authenticate
tool execution, create encrypted receipts or bind JSON reports to a tenant and
immutable head. Future callers must supply those controls before treating parsed
output as execution evidence; see the [JSON regression suite](../../packages/evidence/test/json-normalizer.test.ts).

Verification targets: [runtime](../../packages/evidence/test/runtime.test.ts),
[envelope](../../packages/evidence/test/envelope.test.ts),
[HTTP](../../packages/evidence/test/download-http.test.ts),
[metadata](../../packages/db/test/evidence-artifacts.test.ts) and
[service roundtrip](../../packages/evidence/test/service-roundtrip.test.ts).
Residual: trusted operator attestation is not proof a tool ran in a sandbox.
Product identity/audit integration, live tenant-bound IAM/KMS policies, key rotation
and physical erasure remain #315/#316/#778 obligations. Expiry denies access but
does not delete retained objects. Loopback/LocalStack tests do not establish AWS
durability or deployed cryptographic isolation. Keep bearer URLs out of logs and
preserve pending objects/receipts for reconciliation, per the
[evidence contract](../operations/encrypted-evidence.md).

### B13 — Billing, payment events and ledger (S/T/R/I/D/E; high)

Forged/reordered payment events, tenant reassignment, duplicate usage or concurrent
reservations can grant free service, overcharge or overspend. The
[billing mode contract](../architecture/billing-mode.md) defaults to disabled and
has no checkout/payment network flow. [Payment schema](../../packages/db/migrations/0006_payment_event_schema.sql)
uniquely keys provider/event and reconciliation identity with tenant-qualified
account references; uniqueness alone does not authenticate the sender or compare
replay payloads. [Ledger hardening](../../packages/db/migrations/0010_ledger_hardening.sql)
locks accounts/reservations, bounds reservation admission, validates currency and
terminal transitions, and protects usage/settlement history from mutation. RLS
keeps unassigned payment rows inaccessible to tenant sessions. Synthetic fixtures
are bounded development/test data, not commercial entitlements.

Verification targets: [migration tests](../../packages/db/test/migrations.test.ts)
(payment deduplication, reservation and settlement cases),
[billing fixtures](../../packages/db/test/billing-fixtures.test.ts),
[fixture guard](../../packages/db/test/billing-fixture-guard.test.ts) and
[web billing mode](../../apps/web/test/billing-mode.test.tsx).
Residual: there is no live payment webhook authentication/reconciliation caller,
complete refund/partial-failure accounting path or integrated runtime entitlement
admission here. Do not route live payment traffic to schema-only controls. Payment
payload JSON/error fields need explicit minimization and retention before use.
Ledger ceilings are not proof that every model/tool invocation reserves before
spending; telemetry only observes supplied rows. #703's no-double-charge outcome
requires integrated retries and webhook replays, not just uniqueness constraints.
These schema controls also do not prove complete double-entry reconciliation.

### B14 — Logs, diagnostics and observability export (I/T/R/D; moderate)

Raw prompts, OAuth query strings, provider errors, credentials or attacker labels
can leak through logs/third-party telemetry or exhaust cardinality.
[Configuration redaction](../../packages/config/src/index.ts), fixed boundary
error categories, identity logging restrictions and
[privacy projections](../../packages/observability/src/privacy.ts) constrain what
can leave the process. [Runtime observability](../../packages/observability/src/runtime.ts)
uses those projections; safe data selection precedes export. Audit receipts remain
separate from diagnostic logs and do not imply every effect was performed.

Verification targets: [privacy](../../packages/observability/test/privacy.test.ts),
[API log redaction](../../apps/api/test/logger-redaction.test.ts) and
[identity entrypoint](../../apps/api/test/identity-entrypoint.test.ts).
Residual: arbitrary new log calls, raw exceptions or exporter configurations can
reintroduce disclosure. Review every new interpolation/export boundary, avoid
source/prompt/response bodies by default, and separately qualify operational
retention, access and alert delivery. Static projection tests are not a deployed
collector or incident-response test.

### B15 — CI, dependencies, images and release authority (S/T/R/I/E; high)

A malicious PR, compromised dependency/action or substituted image can inherit
build credentials or ship modified controls.
[CI](../../.github/workflows/ci.yml) uses read-only default permissions,
nonpersisted checkout credentials, pinned actions, frozen dependency installation
and repository gates; [CodeQL](../../.github/workflows/codeql.yml) declares security
analysis. [Image workflow](../../.github/workflows/images.yml) separates ordinary
nonpublishing builds from explicit protected-main publication and attestation.
[Attestation verification](../../scripts/verify-image-attestation.sh) and
[package boundaries](../../.dependency-cruiser.cjs) provide additional checks.

The [owned database launcher](../../packages/db/test/support/database-verification.ts)
runs seven required phases: inventory, tests, catalog, idempotency, migrations,
initial fixtures and repeat fixtures. Its success requires all phases and confirmed
owned-cluster disposal; deadlines, bounded redacted evidence and cleanup ownership
prevent a failed or abandoned local verification from reporting success. The CI
`Database migrations` aggregate requires the `Owned database verification` job
alongside its existing database/operator/planner jobs. See the
[launcher contract](../../packages/db/README.md) and
[launcher tests](../../packages/db/test/database-verification.test.ts).
These are source controls and verification targets, not a new launcher execution
by this assessment or production database assurance.
On failure, CI retains only the bounded launcher archive for one day through a
pinned action; database data remains outside the archive. The required-check guard
permits only that exact final diagnostic step and keeps earlier verification
unconditional. Successful runs skip the upload, so they do not prove the failure
artifact transport executed.

Verification targets: [publication policy tests](../../scripts/tests/test_image_publish_config.py),
[attestation tests](../../scripts/tests/test_image_attestation.py),
[workspace closure tests](../../scripts/tests/test_image_workspace_closure.py)
and exact-head required workflow results. Residual: a lockfile/pin or clean scan
does not prove a dependency benign; dependency install/build executes code.
Protected environments, secret scope, actual ruleset enforcement and deployment
of the verified digest need independent operational evidence. Do not run untrusted
repository jobs with production credentials, weaken gates or infer permission to
publish from a successful build. This assessment performs no publication/deployment.

### B16 — Tenant telemetry datasource acceptance (T/I/E; high)

Related bounded security acceptance: [#1084](https://github.com/CompleteTech-Review/completetech-review-engine/issues/1084),
CTR-REQ-017. Arbitrary datasource SQL can change `app.tenant_id`; a dropdown or
default GUC is not authorization. The administrator-run
[provisioning script](../../infra/observability/provision-telemetry-reader.sql)
creates a new unprivileged per-tenant login, narrow column grants and five
restrictive policies pinned to the administrator-selected tenant independently of
SQL/GUC input. It checks existing forced RLS/policies and ambient PUBLIC access,
rejecting unsafe provisioning atomically. The only global exception is manifest
`id`/`key`; the application tenant factory intentionally refuses this credential.

[Dashboard queries](../../infra/observability/dashboards/review-operations.json)
and the [restricted-login suite](../../packages/db/test/review-telemetry-dashboard.test.ts)
cover aggregates, changed dropdowns/predicates/`set_config`, reconnects, mutation,
sensitive columns, global-column limits and provisioning drift. Recorded historical
CI evidence on predecessor main `cfc2b8817fdbfa92df6836b19fd6fb6baa7f748f` is
[run 44263152193, job 134661163326](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/44263152193/job/134661163326):
16/16 telemetry tests with the matching migration catalog. This is historical
owned-PostgreSQL evidence, not a new execution by this assessment or live Grafana
assurance, and does not certify the updated source baseline or new PR head.
Current-source acceptance for #1084 was separately recorded on ancestor main commit
`e1725aaa12887223cad5be08b191d17c581f0b46` (between `cfc2b881` and the `3a50164d` baseline above): two fresh independent correctness and
security audits found no blocking source defect, and
[CI 44405301224](https://github.com/CompleteTech-Review/completetech-review-engine/actions/runs/44405301224)
passed all 16 telemetry tests on PostgreSQL 16.16, the full owned database verifier
and the required general gates; the matching CodeQL run also passed. The
[closure record](https://github.com/CompleteTech-Review/completetech-review-engine/issues/1084#issuecomment-6993124836)
distinguishes this current-source evidence from historical premerge review timing
and deferred live rollout. That bounded repair does not require this threat-model
report to be merged. This report serves #706 and still requires its separate
independent human security acceptance, fresh final-head engineering reviews and
protected integration before it can merge. Neither record certifies an earlier
review retroactively.

Residual: [the runbook](../operations/review-telemetry-dashboard.md) requires
approved secret delivery, verified TLS, tenant-authorized Grafana access, safe
search path, rotation with reconnect and revocation of existing sessions. Live
datasource installation and deployed secret provisioning remain external rollout,
explicitly outside #1084's bounded source acceptance. Later administrative grants
or policy drift can invalidate the provisioning-time checks. Rollback revokes the
dedicated capability and removes its datasource while retaining tenant RLS.

### B17 — Response recording, private fixtures and replay (S/T/I/D/E; high)

The [fixture recorder](../../packages/review/src/fixture-recorder.ts) crosses a
separate provider-response → local-file → replay boundary. Its files are not the
encrypted EvidenceArtifacts of B12 and are not protected by B14's observability
projections. A caller must authorize both capture and replay, supply an already
authorized adapter, and isolate the trusted private directory per tenant/trust
domain. A request digest is neither tenant identity nor an access grant. No
automatic gateway/operator integration or recording is enabled by this library.

The [recorder contract](../architecture/fixture-recorder.md) keeps requests in
memory, replaces free text and private scalar values, validates structured output
before and after transformation, and pins a copied redaction policy. The bounded
`publicStrings` list and schema property names must be source-owned public policy,
never derived from tenant input, prompts, private output or credentials. A schema
proves shape, not privacy; declaring a private value public defeats this policy.
Unsalted request digests reveal equality and permit low-entropy guessing. Array
cardinality, optional-field presence, schema names, usage and finish reason remain
sensitive metadata. Do not record when those residual facts cannot be retained.

The directory and files require the current UID and exact `0700`/`0600` modes.
Bounded, canonical reads reject final symlinks, nonregular files, incorrect policy
digests and unsafe scalar vocabulary. Publication writes only sanitized bytes,
checks the opened descriptor, syncs, links without replacing an existing fixture,
removes the temporary link and syncs the directory. These controls trust ancestors
and other processes with the same UID; they are not a hostile same-UID filesystem
sandbox. A crash/cancellation can leave a sanitized temporary file or published
fixture with uncertain acknowledgement; inspect/replay rather than overwrite.

Verification targets: the [recorder tests](../../packages/review/test/fixture-recorder.test.ts)
cover schema-incompatible redaction, mutable/accessor inputs, malformed usage,
identity mismatch, unsafe paths/modes/envelopes, duplicate races and cancellation.
The caller's deadline bounds waiting, not remote execution; the busy slot remains
held until work settles. Separate recorder instances can both invoke before only
one publishes, so duplicate checks are not once-only paid dispatch. Trusted
composition must enforce actor/tenant, terms, endpoint, credentials and budget
admission before every network operation. Replay creates a mock adapter and never
falls back to a real provider; synthetic stream chunks do not reproduce vendor
stream boundaries or private finding semantics. Tests use synthetic providers;
live recording, legal permission and deployed confidentiality are unverified.
Retain existing fixtures under their access/retention policy during rollback.

### B18 — Developer feedback and precision attribution (S/T/R/I; moderate)

Forged actors, unrelated publication IDs, withdrawn reactions or untrusted times
can manufacture acceptance/rejection or corrupt evaluation metrics. The
[feedback mapper](../../packages/github-app/src/feedback-signals.ts) uses a supplied
published-finding index, rejects malformed attributable records, ignores bot/ghost
or unattributable actors, and requires a trusted eligible-reactor set. The caller
must authenticate deliveries and scope the index and eligible actors to the same
installation/repository/run; these pure functions establish none of that authority.
[Scoring](../../packages/evaluation/src/feedback-precision.ts) validates finding/run
links, deduplicates signals, retains neutral overrides and treats reopen as
withdrawal of thread resolution rather than all previous feedback.

Verification targets: [mapping](../../packages/github-app/test/feedback-signals.test.ts),
[entrypoint](../../packages/github-app/test/feedback-entry.test.ts),
[domain](../../packages/core/test/feedback-signals.test.ts) and
[precision](../../packages/evaluation/test/feedback-precision.test.ts) tests.
Residual: receipt-time ordering is approximate; a commit timestamp is untrusted
without caller normalization. Current reaction snapshots cannot withdraw appended
history, and immutable feedback rows must not be replaced/deleted to simulate it.
The current sanitized publisher emits no extractable suggestion; activating that
capture requires a reviewed publisher/trust contract. The
[component limitations](../../packages/github-app/README.md) keep webhook/polling
composition, live actor eligibility, durable withdrawal/persistence semantics and
evaluation-gate integration open under #782. Synthetic mapping does not prove
authenticated feedback capture or production precision.

## Review and acceptance record

The boundary inventory and source-backed mitigations above provide the reviewable
artifact for #706's “Every trust boundary has mitigations” criterion, including
explicit unavailable-feature containment where implementation is missing. They
do **not** attest that every required production mitigation is implemented.
Security reviewers must challenge missing boundaries and confirm the remaining
activation blockers, particularly sandbox execution, live App permission
separation, gateway spending/data transfer, and future planner/payment writes.

| Acceptance item                    | Status / required evidence                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Boundary inventory and mitigations | Documented B01–B18; gaps and evidence scope explicit                                                                                 |
| Reviewed by security               | Pending independent **human** security acceptance of the final CI-green commit; authoring this file and AI reviews do not satisfy it |
| Final-head engineering reviews     | Two fresh independent zero-finding reviews required by the replacement contract; later edits invalidate them                         |
| External penetration test          | Separate #707 scope and authorization; not performed by this assessment                                                              |
| Production activation              | Not granted; component/owned-service success does not waive the residual prerequisites                                               |

Record reviewer identity, exact reviewed commit, scope, findings/disposition and
CI run links in the PR/issue evidence. Review should trace each boundary to code
and negative tests, examine at least one cross-tenant/replay/uncertain-outcome path,
and verify that source-only claims are not presented as runtime assurance.
No security-review approval is prefilled here. Issue #706's
[human security acceptance requirement](https://github.com/CompleteTech-Review/completetech-review-engine/issues/706#issuecomment-6615782599)
and [successor PR restrictions](https://github.com/CompleteTech-Review/completetech-review-engine/issues/706#issuecomment-6767326962)
require this work to remain draft and prohibit merging or closing #706 until an
independent human security reviewer records acceptance. The two independent AI
engineering reviews are additional requirements, not substitutes for that human
disposition. Record the reviewer, exact commit, scope and resolved findings in the
PR/issue; later edits require renewed acceptance under the replacement contract.
The [Definition of Done](../governance/definition-of-done.md) also remains in force.
Repository/hosted CI, both final-head engineering reviews and independent human
security acceptance remain pending for the new PR head.

Revisit this model when a new caller/route, privilege, provider, payment channel,
sandbox runner, store or external write is added. Updates must include changed
assets/flows, negative verification and residual ownership. Documentation rollback
is reverting this file; it must not disable any runtime safeguard or erase audit,
workflow, billing or uncertain-publication evidence.
