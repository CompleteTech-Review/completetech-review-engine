# Threat model (STRIDE): review app, planner app, sandbox, gateway and billing

<!-- ctr-key: CTR-E21-F02-T01 -->

- **Status: DRAFT.** This document is not an accepted architecture decision, not a
  security approval, and not a security policy. Nothing in it grants a mitigation.
- **Tracking:** #706 (`Refs #706`, not a closing reference). The external penetration test is
  #707 (`CTR-E21-F02-T02`).
- **Baseline:** `main` `75ef490a3802e300d512459f50ff18fad84b5c9f` (2026-11-11). This refresh
  replaces the earlier baseline `2ae8459` (2026-11-10). Between the two, `main` gained #1044
  (`4f48acc`, fixture isolation and catalog baseline, test and CI only), #1047 (`a25973f`,
  published-text remediation) and #1048 (`75ef490`, versioned finding fingerprints). Every
  "implemented" statement describes `75ef490`. Open pull requests are not counted as
  implemented.
- **Review record:** pending. Section 11 lists the required human security review, which
  has not happened. GitHub records no APPROVED review on the merged heads of #1044, #1047 or
  #1048 (a platform observation). Independent model review status is recorded separately in section 11.

## 1. Scope and vocabulary

**In scope:** the review app and planner app webhook ingress, the API and web surfaces, the
worker and Temporal, the review pipeline, the model gateway (mock and planned), the planned
sandbox and egress path, the planner write path, tenant data in Postgres, the billing
channel and ledger, publication of model text to GitHub, and CI and supply-chain controls.

**Out of scope:** the external penetration test (#707), hosting and infrastructure choices
(owner decision recorded on #268 and #437; ADRs 0008 and 0009 are in draft PR #1053, open and not merged), security policy
decisions, and any change to rulesets, permissions or CODEOWNERS.

Status labels used below:

| Label       | Meaning                                                               |
| ----------- | --------------------------------------------------------------------- |
| Implemented | Present in tracked source or docs at the baseline. Evidence is cited. |
| Partial     | Some of the mitigation exists. The gap is stated.                     |
| Planned     | Tracked by an issue in `planning/manifest.yaml`. Not in code.         |
| Proposed    | A recommendation in this draft. Not accepted.                         |
| Unverified  | Depends on an input that is not in the repository.                    |

Short file names in this draft refer to these paths: `app.ts`, `webhook-ingress.ts` and
`webhook-signature.ts` are in `apps/api/src/`. `config/index.ts` is
`packages/config/src/index.ts`. `sanitize.ts` and `fingerprint.ts` are in
`packages/core/src/`. `publisher.ts` and `pipeline.ts` are in `packages/review/src/`.
`load-billing-fixtures.ts`, `billing-loader.ts` and `load-args.ts` are in `packages/db/src/`
(the last two under `fixtures/`).

## 2. Inputs and their limits

- **Requirements:** `CTR-REQ-018` (cross-tenant leaks, prompt-injection privilege escalation,
  unsafe execution), `CTR-REQ-019` (phased rollout tests), `CTR-REQ-033` (untrusted code only
  in microVM or gVisor class isolation, without secrets), `CTR-REQ-034` (review and planner
  apps are separate GitHub Apps). Source: `planning/requirements.md`.
- **Specification sections 30 and 31:** not in this repository. Only references exist, in
  `planning/manifest.yaml` and in issue bodies. This draft does not quote or paraphrase them.
  The missing input is tracked by #236, "Import spec v1.2 and figures into docs/ with change
  control" (open). Anything this draft would map to §30 or §31 is **Unverified**.
- **ADRs:** 0002 (managed inference providers), 0003 (approve capability) and 0007 (row level
  security) are all **Proposed**. Issue #925 is closed, but that closure does not change ADR
  status. None of them is Accepted on `main`.
- **Hosting decision and ADRs:** on 2026-11-11 the owner selected AWS, Terraform and Temporal
  Cloud from the prepared architecture options. The selection is recorded in owner comments on
  #268 (https://github.com/CompleteTech-Review/completetech-review-engine/issues/268#issuecomment-6784178629)
  and #437 (https://github.com/CompleteTech-Review/completetech-review-engine/issues/437#issuecomment-6784178930).
  The common AWS design in those comments includes SQS/DLQ, private S3, Secrets Manager and a
  separate Firecracker-capable sandbox host. Region, numeric budget, workload, availability
  target and a named operations owner are not specified and remain deployment parameters to be
  set. ADR 0008 (hosting and infrastructure as code) and ADR 0009 (Temporal deployment) are in
  draft PR #1053 (open, head `d7bcef8`). Their status headers read `Accepted`, which records that
  selection. The PR is not merged, so `docs/adr/` on `main` has no ADR 0008 or 0009. The
  coordinator's record says the final model review of `d7bcef8` found no new policy decision and
  that the criteria of #268 and #437 are met. Nothing is provisioned, and no mitigation in this
  draft is implemented by the selection.
- **Role model:** `docs/architecture/role-model.md` states that the permission matrix is
  intentionally empty. `packages/core/src/roles.ts` says the same.

## 3. System overview at the baseline

| Component              | Path                                         | What it does at the baseline                                                                                                                                              | Status           |
| ---------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| API                    | `apps/api/src/app.ts`, `webhook-ingress.ts`  | Serves `/healthz`, `/readyz` and `/`. Registers webhook routes for `review` and `planner`.                                                                                | Partial          |
| Worker                 | `apps/worker/src/worker.ts`, `activities.ts` | Connects to Temporal with `TEMPORAL_ADDRESS`. Defines prepare and complete review activities.                                                                             | Partial          |
| Web                    | `apps/web/app/`                              | Static pages and a billing-mode banner. Startup guard validates `BILLING_MODE`. No login.                                                                                 | Partial          |
| Review pipeline        | `packages/review/src/`                       | Runs a mock pipeline. `MockModelGateway` is heuristic. The dry-run publisher writes payloads to a local directory. Fingerprint anchor and worker modules merged in #1048. | Partial (mock)   |
| Core                   | `packages/core/src/`                         | Domain types, sanitizer (`sanitize.ts`), fingerprints (`fingerprint.ts`, #1048), role vocabulary.                                                                         | Implemented      |
| Database               | `packages/db/`                               | Migrations `0001` to `0020`, fixture loader, catalog tests. Migration-fixture isolation and catalog baseline merged in #1044 (test and CI only).                          | Partial (no RLS) |
| Config                 | `packages/config/src/index.ts`               | Validates environment at start, redacts secret keys, parses `BILLING_MODE`.                                                                                               | Implemented      |
| Temporal, Postgres, S3 | `docker-compose.yml`                         | Local development services only.                                                                                                                                          | Local only       |

**Not present in code at the baseline:** user authentication or sessions; a dashboard API;
a GitHub API client (no `octokit` or `api.github.com` reference in `apps/` or `packages/`);
any live model-provider call (no `fetch` or HTTPS client in `packages/review/src`); BYOK or
provider key configuration; a sandbox runner or egress proxy; planner write code (the flag
`PLANNER_WRITES` defaults to `false`); Stripe or Marketplace integration (only the
`BILLING_MODE` enum names them); a base-branch configuration loader.

```mermaid
flowchart LR
  GH["GitHub webhooks"] -->|"B1 and B2: HMAC checked, 503 on success"| ING["apps/api ingress"]
  ING -.->|"not built: persist then acknowledge (#292)"| DB[("Postgres")]
  DB -.->|"not built: RLS (ADR 0007, Proposed)"| WK["worker and Temporal"]
  WK -->|"mock only"| MG["mock model gateway"]
  MG -.->|"planned: API key or cloud provider"| PRV["model providers"]
  WK -.->|"planned: sandbox, no secrets"| SB["sandbox"]
  SB -.->|"planned: allowlist proxy"| EG["egress"]
  WK -->|"dry run to local directory"| PUB["publisher (dry run)"]
  PUB -.->|"planned: live GitHub writes"| GH
```

Solid arrows are present at the baseline. Dotted arrows are planned or not built.

## 4. Flows

### F1. Webhook delivery (review and planner)

| Step | Behaviour at the baseline                                                                                                                              | Evidence                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| 1    | Requests outside `/github/webhooks/` are not handled by this layer. Unknown apps get 404. Non-POST methods get 405 with `Allow: POST`.                 | `webhook-ingress.ts` `guardWebhookPaths`                               |
| 2    | Per-app, per-client admission limit: 60 POSTs per minute, held in process memory.                                                                      | `webhook-ingress.ts` `WEBHOOK_RATE_LIMIT` (line 67)                    |
| 3    | Body read as a raw buffer, up to 25,000,000 bytes. Only `application/json` and `application/x-www-form-urlencoded` are accepted.                       | `MAX_WEBHOOK_PAYLOAD_BYTES`, `ACCEPTED_WEBHOOK_CONTENT_TYPES`          |
| 4    | HMAC-SHA256 over the raw bytes with the app's current key, and the previous key during rotation. Compared with `timingSafeEqual`. Failure returns 401. | `webhook-signature.ts:29-42`, `verifyWebhookRequest` (401 at line 217) |
| 5    | No current secret configured: 503 before signature inspection.                                                                                         | `signingKeys`, `verifyWebhookRequest`                                  |
| 6    | Valid signature reaches the handler, which returns **503** `webhook_unavailable`. Nothing is persisted, queued or acknowledged.                        | `sendUnavailable` (line 158)                                           |

Consequence: the route never reports success at the baseline. GitHub deliveries are refused
with 503 or 401, not accepted. Durable acceptance is `CTR-E04-F01-T03` (#292). Deduplication is
tracked by the receiver issue #244 and by feature `CTR-E04-F02`.

### F2. Review run (mock)

Mock fixtures feed `packages/review`. The pipeline calls `MockModelGateway` or
`FixtureReviewGateway`. Findings go through the sanitizer and the body-size assertion
(`assertReviewBodyWithinLimit`, `publisher.ts:49`, called at `publisher.ts:316`). The output
is a dry-run payload stored in a local directory (`storeDryRunPayload`, `publisher.ts:426`).
No GitHub write occurs. Both gateways also pass the repository file contents they receive to the fingerprint anchor worker (`fingerprint-anchor.ts`; see D-05).

### F3. Model call (planned)

Planned: a gateway with vendor API keys or cloud-provider routes (ADR 0002, Proposed;
`CTR-E06-F03`), BYOK keys held as vault references and never mounted into a sandbox
(`CTR-E06-F11-T02`, #339), provider-terms records (#856). None of this is in code. The
`provider-adapter.md` schema check rejects malformed output but states it is not a sandbox
(`docs/architecture/provider-adapter.md`, around line 94).

### F4. Untrusted repository execution (planned)

Planned: a microVM or gVisor runner on a separate host, read-only snapshots, no secrets,
egress only through an allowlist proxy, platform-supplied tool configuration for fork PRs
(`CTR-E08-F01` to `F03`; #201, #364, #365, #367, #776). None of this is in code. The
`planning/requirements.md` entry for `CTR-REQ-033` is the requirement text. Database
fixture isolation (#1044, merged as `4f48acc`) is a test and CI control. It is a different
control and is **not** an OS sandbox.

### F5. Planner session and writes (planned)

Planned: the planner app writes issues, milestones and Project fields only after an approval
bound to a draft version (`CTR-REQ-038`, `CTR-E19-F09`, `CTR-E19-F10`). At the baseline the
planner route only performs the signature step and then returns 503. `PLANNER_WRITES`
defaults to `false`, and no write code exists.

### F6. Billing (disabled)

`BILLING_MODE` defaults to `disabled`, and invalid values throw
(`packages/config/src/index.ts:48`, `parseBillingMode` at line 99). The web startup guard
validates it (`apps/web/scripts/startup-guard.mjs`). Ledger and payment-event tables exist
(migrations `0004`, `0006`, `0008`, `0010`). No payment provider call and no billing webhook
exist. Billing webhooks and reconciliation are `CTR-E20-F03` (M5).

## 5. Trust boundaries

| ID  | Boundary                                       | Data crossing                       | Current controls (evidence)                                                                                                                                                                                                              | Status                                                                  |
| --- | ---------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| B1  | Internet to review webhook route               | Raw GitHub delivery                 | Signature check, size cap, admission limit, fixed errors (F1)                                                                                                                                                                            | Implemented; no acceptance                                              |
| B2  | Internet to planner webhook route              | Raw GitHub delivery                 | Same controls, separate secrets, no fallback to review secrets (`packages/config/src/index.ts:41-42`, `app.ts:103-116`)                                                                                                                  | Implemented; no acceptance                                              |
| B3  | Browser to web and dashboard API               | Requests, session                   | None for identity. The web app has no login. No dashboard API.                                                                                                                                                                           | Planned (E03-F05, M4)                                                   |
| B4  | API or worker to GitHub                        | App JWT, installation tokens        | Config holds `GITHUB_APP_ID` and `GITHUB_PRIVATE_KEY` only (`packages/config/src/index.ts:35-36`). No client.                                                                                                                            | Planned (E03-F03-T01, #279)                                             |
| B5  | Worker to Temporal                             | Workflow tasks                      | `NativeConnection.connect({ address })` with no TLS or namespace auth (`apps/worker/src/worker.ts:16`)                                                                                                                                   | Local only; Temporal Cloud selected on #437; ADR 0009 in draft PR #1053 |
| B6  | Pipeline to model gateway and providers        | Prompts, repository text, responses | Mock gateway only. No outbound model call in `packages/review/src`.                                                                                                                                                                      | Planned (E06-F03, E06-F11)                                              |
| B7  | Repository content and tool config to pipeline | Diffs, file text, PR-head config    | Fixture input in the review path. The fingerprint anchor worker parses the file contents it is given, within input bounds (D-05). No base-branch loader found.                                                                           | Planned (CTR-REQ-023, E07-F03)                                          |
| B8  | Sandbox to host and egress                     | Code execution, network             | None. No runner or proxy.                                                                                                                                                                                                                | Planned (E08-F01, E08-F02)                                              |
| B9  | Application to Postgres                        | Tenant rows                         | `tenant_id` columns and composite foreign keys (`0001_tenancy.sql`). Application-layer filtering only. No `ENABLE ROW LEVEL SECURITY` in any migration (checked at `75ef490`, including `0020`).                                         | Partial; RLS planned, ADR 0007 Proposed                                 |
| B10 | Planner app to GitHub writes                   | Issues, milestones, Project fields  | `PLANNER_WRITES` defaults to `false`. No write code.                                                                                                                                                                                     | Planned (E19-F09 to F11)                                                |
| B11 | Billing channel to ledger and payment provider | Entitlements, payment events        | `BILLING_MODE` default `disabled`, invalid values throw. Schema only for ledger and payments.                                                                                                                                            | Partial; no provider integration                                        |
| B12 | Model or tool text to published GitHub text    | Review bodies, check output         | `sanitizePublishedText` (`packages/core/src/sanitize.ts:499`) applied in `publisher.ts:180` and `renderReviewBody` (`publisher.ts:243`). Body cap at `publisher.ts:49,316`. Remediation #1047 merged (`a25973f`); review status in P-01. | Partial; review status in P-01, P-02 and I-07                           |
| B13 | CI, build and supply chain to registry         | Source, images, attestations        | Workflows use `pull_request` (not `pull_request_target`). Default `contents: read`. Image publish runs only on non-PR events (`images.yml:80`). All `uses:` references are pinned to commit SHAs.                                        | Implemented for these checks; see S-11, I-08                            |
| B14 | Logs and telemetry to third-party tools        | Request metadata, config            | Logger redact list (`app.ts:35-46`). `redactConfig` masks secret keys (`packages/config/src/index.ts:112-128`). Ingress logs status and code only.                                                                                       | Partial; alerting planned (E21-F06)                                     |

## 6. Assets

| Asset                                          | Where it lives                                                       | Protection at the baseline                                                        | Gap                                                                 |
| ---------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| GitHub App private keys, webhook secrets       | Environment; `SECRET_KEYS` in `packages/config/src/index.ts:112-122` | Redacted in `redactConfig`; `.env` must not be committed (CONTRIBUTING section 6) | No vault references. Recovery drill planned (#714).                 |
| Installation tokens                            | Not in code                                                          | None                                                                              | Minting not built (#279)                                            |
| Customer repository content, diffs, evidence   | Planned S3 bucket `ctr-evidence` (local LocalStack)                  | Local development only                                                            | Per-tenant envelope encryption planned (`CTR-E05-F09-T01`)          |
| Tenant data in Postgres                        | `packages/db` schema                                                 | `tenant_id`, composite foreign keys, append-only audit triggers on roles (`0020`) | No RLS. Tenancy suite planned (#708).                               |
| BYOK and provider keys                         | Not in code                                                          | None                                                                              | Planned (#339)                                                      |
| Billing entitlements, ledger, payment events   | Migrations `0004` to `0010`                                          | Schema hardening (`0010`); test-only fixture loader with CLI targeting guard      | No provider integration. Duplicate-charge tests planned.            |
| Planning manifest and Project write capability | Planner app (planned)                                                | Not implemented                                                                   | Planner writes not built                                            |
| Published review text and check output         | GitHub (planned live writes)                                         | Sanitizer on `main` (#1047, `a25973f`); dry-run only                              | No recorded approving review for #1047; second model review pending |

## 7. STRIDE table

Each row names the threat, the control present at the baseline, the gap, and the tracking
issue. Issue states are as reported by the GitHub API on 2026-11-11, and may change.

### 7.1 Spoofing, tampering and repudiation

| ID   | Boundary | Threat                                                                  | Implemented control (evidence)                                                                                                                                                                                                                                                                  | Planned gap or proposal                                                                                                                                                                                                                                                                               | Tracking                                                                                      |
| ---- | -------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| S-01 | B1       | Forged delivery                                                         | HMAC-SHA256 over raw bytes, `timingSafeEqual` (`webhook-signature.ts:42`); 401 before any handler; per-app keys                                                                                                                                                                                 | Deduplication by `X-GitHub-Delivery`; durable accept before any side effect                                                                                                                                                                                                                           | #291 closed (merged via #1042); #244 and #292 open                                            |
| S-02 | B2       | Forged delivery to planner route                                        | Separate planner secret, no fallback (`packages/config/src/index.ts:41-42`)                                                                                                                                                                                                                     | Planner-specific permission tests                                                                                                                                                                                                                                                                     | #278 open                                                                                     |
| S-03 | B1, B2   | Spoofed client address defeats per-client limit                         | `TRUST_PROXY` defaults to `false` (`packages/config/src/index.ts:32`); Fastify `trustProxy` set from it (`app.ts:80`)                                                                                                                                                                           | Deployment must overwrite `X-Forwarded-For`. No deployment definition exists in this repository.                                                                                                                                                                                                      | E21-F01 (M6). Issue number not verified.                                                      |
| S-04 | B3       | Unauthenticated dashboard or planner access                             | None. No login, session or dashboard API. Roles recorded but not enforced (`role-model.md`, `roles.ts`).                                                                                                                                                                                        | Login (E03-F05, M4); deny-by-default authorization middleware; audited decisions                                                                                                                                                                                                                      | #287 open; #198 open (RBAC)                                                                   |
| S-05 | B9       | Cross-tenant read through a query that omits the tenant filter          | `tenant_id` on tenant tables; composite foreign keys stop cross-tenant references, not reads (`0001_tenancy.sql`)                                                                                                                                                                               | RLS on every tenant table (ADR 0007, Proposed); CI check that fails on a table without `tenant_id` or policy                                                                                                                                                                                          | #310 open; #311 open; #708 open; #925 closed (ADR still Proposed)                             |
| S-06 | B4       | Long-lived or over-scoped GitHub tokens                                 | None in code                                                                                                                                                                                                                                                                                    | Minting with per-installation cache and least-privilege scopes; dual-key rotation runbook                                                                                                                                                                                                             | #279 open; #280 open                                                                          |
| S-07 | B10      | Planner writes beyond an approved draft; unauthorized approval          | `PLANNER_WRITES` defaults to `false`; no write code                                                                                                                                                                                                                                             | Approval bound to draft version; idempotent writes; read-back verification (CTR-REQ-038, -039)                                                                                                                                                                                                        | E19-F09, F10, F11 (M4). Proposed: reject unauthorized approvals and audit them (CTR-REQ-038). |
| S-08 | B9       | Fixture or migration tooling run against a non-local database           | `load-billing-fixtures.ts:11` runs `assertLocalFixtureDatabase` (`load-args.ts:76`), which refuses non-local hosts and `NODE_ENV=production` (`load-args.ts:76-81`). **Only the CLI does this.** `loadBillingFixtures` trusts the `Pool` it is given (`billing-loader.ts:72-73`).               | Keep programmatic callers responsible for targeting, or add the same guard at the loader (R-10). The migration-fixture isolation in #1044 (merged as `4f48acc`) is test and CI infrastructure. It is not this guard.                                                                                  | #1044 (merged, test and CI). #685 closed; #1045 merged (`50f222d`). See section 10.           |
| S-09 | B1, B2   | Repudiation of accepted deliveries                                      | Ingress logs status and code only. Nothing is accepted yet.                                                                                                                                                                                                                                     | Durable record before 2xx (CTR-E04-F01-T03). Audit of decisions (E17-F07, M4).                                                                                                                                                                                                                        | #292 open                                                                                     |
| S-10 | B1       | Repudiation or refusal of GitHub traffic (false 429)                    | Per-process limit with 60 per minute (`webhook-ingress.ts:67`)                                                                                                                                                                                                                                  | Shared GitHub sender addresses can be refused. Limit and key need sizing against peak. Recorded as a known risk in `docs/architecture/webhook-signatures.md`.                                                                                                                                         | #292 (named in doc)                                                                           |
| S-11 | B13      | Unreviewed change reaches `main`; PR code runs with publish credentials | `pull_request` triggers; `contents: read` default; publish job only on non-PR events (`images.yml:80`); linear history and no force-push in ruleset. **Observed:** #1044, #1047 and #1048 merged to `main` on 2026-11-11. GitHub records no APPROVED review on their merged heads (section 11). | **Known risk:** ruleset has `required_approving_review_count` 0, `require_code_owner_review` false, `bypass_actors` empty. CODEOWNERS has one identity (`*  @CompleteDotTech`) and says a second identity is needed before required approvals can be enabled. This draft does not change the ruleset. | #252 open; #751 open.                                                                         |

### 7.2 Information disclosure

| ID   | Boundary | Threat                                                      | Implemented control (evidence)                                                                                                                               | Planned gap or proposal                                                                                                 | Tracking                                                     |
| ---- | -------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| I-01 | B1, B2   | Secrets or payloads in logs or error bodies                 | Fixed error bodies with no URL echo (`webhook-ingress.ts:328-365`); logger redact list (`app.ts:35-46`); logger-redaction test                               | Fastify's default serializer records no headers, so the redact list is defence in depth only                            | E21-F06 (M6)                                                 |
| I-02 | B14      | Prompt or response bodies sent to third-party observability | The DoD requires that telemetry not add prompt or response bodies by default. No exporter in the code reviewed here.                                         | Verify when observability is built (`docs/architecture/observability.md`, not re-verified in this draft)                | E21-F06                                                      |
| I-03 | B6       | Customer code or prompts sent to an unapproved provider     | Mock gateway only. No outbound model call. ADR 0002 Proposed.                                                                                                | Provider-terms records; no subscription connectors (CTR-REQ-031)                                                        | #856 open; E06-F05-T01                                       |
| I-04 | B6, B8   | BYOK keys mounted into a sandbox or readable across tenants | None. BYOK not present.                                                                                                                                      | Vault references, tenant match, no sandbox mount (proposal: test in `CTR-E21-F03-T02`)                                  | #339 open; #852 open                                         |
| I-05 | B9       | Cross-tenant data disclosure                                | See S-05                                                                                                                                                     | See S-05                                                                                                                | #310, #311, #708                                             |
| I-06 | B4       | Installation token exposure in logs                         | None in code (no token)                                                                                                                                      | Redaction on token handling when built. `SECRET_KEYS` (`packages/config/src/index.ts:112-122`) covers config keys only. | #279 open                                                    |
| I-07 | B12      | Model-produced text reveals credentials in published output | Redaction patterns for credential shapes, documented in `publication-sanitization.md`. 61 `it(` cases in `packages/core/test/sanitize.test.ts` at `75ef490`. | Pattern-based and best-effort. Do not treat as a complete control. #1047 review status: section 11 and P-01.            | #1047 (merged, `a25973f`); #398 closed; #891 open; #399 open |
| I-08 | B13      | Secrets in build artefacts or logs                          | `images.yml` pushes with `GITHUB_TOKEN`; no secrets in workflow inputs reviewed                                                                              | Review scans and workflow log policy (E21-F06, supply chain)                                                            | Not verified in this draft                                   |

### 7.3 Denial of service

| ID   | Boundary | Threat                                                                                               | Implemented control (evidence)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Planned gap or proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Tracking                                                                             |
| ---- | -------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| D-01 | B1, B2   | Large or frequent POSTs                                                                              | 25 MB body cap; per-app per-client admission limit (`webhook-ingress.ts:67`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | The 25 MB body is buffered before verification. HMAC runs synchronously on the event loop: a median of about 11 ms per 25 MB per key on the author's host, and about 26.6 ms on a separate reviewer host, per `webhook-signatures.md`. Limit is per process. Proposal: concurrency and deadline limits (noted as a gap in `webhook-signatures.md`).                                                                                                                                                                                                                         | #292 (named in doc)                                                                  |
| D-02 | B5, B1   | Worker or Temporal loss drops accepted deliveries                                                    | Ingress accepts nothing, so nothing is lost yet                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Persist before 2xx, dead-letter queue, chaos tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | #292; #710 open; #179 open                                                           |
| D-03 | B9       | Unbounded tenant work                                                                                | Not built                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Per-tenant fairness and concurrency (E21-F12)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | #722 open                                                                            |
| D-04 | B6       | Provider outage or runaway spend                                                                     | Not built (mock only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Budget gates and spend stops (E14, M2); incident tooling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | #717 open                                                                            |
| D-05 | B7       | Untrusted PR file content makes the fingerprint anchor worker fail or stall, so the review run fails | Input bounds before the worker starts: at most 100 files, 1 MiB per file (path and content), 8 MiB in total, 10,000 specs (`fingerprint-anchor.ts`, `validateAnchorFiles`, `extractAnchors`). Each worker has a 5 s timer and a 128 MB old-generation heap cap, and is terminated when it settles (`fingerprint-anchor.ts`). At most 4 anchor workers run per process (`MAX_ADMITTED`). The worker fails on parser diagnostics, caps the walk at 100,000 nodes and depth 256, and caps each anchor at 64 KiB (`fingerprint-worker.ts`). Errors are content-free codes: `INVALID_INPUT`, `RESOURCE_LIMIT`, `UNANCHORABLE`. The worker parses its input and does not execute it. | Not an OS sandbox. The worker is a `worker_threads` thread inside the host process, started with `execArgv: []` and no permission flags, so it is not isolated from the host's file system or environment. The bounds limit input size and time, not capability. A failure throws out of the gateway, and the pipeline's failure branch records the run as `failed` with `blocking: true` (`pipeline.ts:153-158`), so untrusted input can block a review. Limits are per process, with no per-tenant fairness. The 5 s and 128 MB values are not load-tested in this draft. | #1048 (merged, `75ef490`); #722 (fairness); #710 (chaos). No issue for these bounds. |

### 7.4 Elevation of privilege and untrusted execution

| ID   | Boundary | Threat                                                               | Implemented control (evidence)                                                                                                                                            | Planned gap or proposal                                                                                         | Tracking                                   |
| ---- | -------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| E-01 | B7       | Repository text steers the model to hide findings or escalate        | Output schema check (`provider-adapter.md`). Evidence levels defined (CTR-REQ-025). `model_inferred` cannot block by default is a **requirement**, not verified in code.  | Repository text treated as data; corpus of cases; AI-addressed text becomes a finding                           | #853 open; #891 open; #399 open; #178 epic |
| E-02 | B7, B8   | PR-controlled install or test scripts run with host or secret access | None. No runner. No `child_process` use in non-test production source (checked at `75ef490`).                                                                             | microVM or gVisor runner, no secrets, read-only snapshots, install scripts never run for fork PRs (CTR-REQ-033) | #201, #364, #776, #203, #367 open          |
| E-03 | B7       | A PR changes its own review policy                                   | None in code                                                                                                                                                              | Base-branch read only; tighten-only policy (CTR-REQ-023)                                                        | E07-F03, E17-F01, E17-F02                  |
| E-04 | B8       | Sandbox reaches the internet or the host network                     | None                                                                                                                                                                      | Egress proxy allowlist (#365) and isolation suite (#776)                                                        | #365, #776 open                            |
| E-05 | B9       | Migration or role changes grant access without audit                 | Append-only audit triggers on `member_roles` (`0020_role_model.sql`, `role-model.md`)                                                                                     | Authorization matrix and deny-by-default middleware                                                             | #287 open                                  |
| E-06 | B10      | Planner app writes code, reviews or checks                           | Planner app secrets separate. Permission split is an external GitHub App setting not verifiable from code.                                                                | Permission tests (`CTR-E03-F02-T03`)                                                                            | #278 open                                  |
| E-07 | B2       | Review app holds planner permissions                                 | Same as E-06, for review app                                                                                                                                              | Permission tests (`CTR-E03-F01-T03`)                                                                            | #756 open                                  |
| E-08 | B11      | Live billing channel enabled by typo or environment drift            | `BILLING_MODE` default `disabled`; invalid values throw (`parseBillingMode`, `packages/config/src/index.ts:99`); web startup guard (`apps/web/scripts/startup-guard.mjs`) | Restart-only mode change documented (`billing-mode.md`); live channel gating is not built                       | E20-F01 (M0), E20-F03 (M5)                 |

### 7.5 Billing, ledger and publication

| ID   | Boundary | Threat                                              | Implemented control (evidence)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Planned gap or proposal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Tracking                                                |
| ---- | -------- | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- |
| B-01 | B11      | Duplicate or out-of-order billing events            | Append-only ledger migrations (`0008`, `0010`); payment-event schema (`0006`). Behaviour not reviewed in this draft.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Reconciliation, idempotent webhooks, no-double-charge tests (E20-F07)                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | E20-F03, E20-F07 (M5)                                   |
| P-01 | B12      | Markdown, mentions, HTML or links in published text | `sanitizePublishedText` (`sanitize.ts:499-555`) on titles, locations and bodies. `removeMarkup` (`:406`) drops Markdown images, links, reference definitions and raw HTML, replacing them with markers such as `[link removed]` and `[image removed]`. URL rules (`:522-525`) replace any `scheme://` target, `www.`, `mailto:`, `xmpp:`, `ftp:`, `data:` and `javascript:` targets with `[link removed]`. Mentions get a zero-width space after `@` (`:537`). HTML is escaped (`:539`), Markdown is escaped, and inputs over 4096 characters with markup are marked `[content omitted]`. Length caps apply. There is no link allowlist (`publication-sanitization.md`). | **Review status: partial.** #1047 merged from head `40e3cd4` (to `main` as `a25973f`) on 2026-11-11 without the required review pair. An Opus review of the source after merge reports zero findings on `40e3cd4`. The second model review (Sol) is pending. There is no human review. Patterns are best-effort. Schemes without `://` other than those listed (for example `tel:`) are not matched by these rules, and this draft did not test them. Adversarial coverage is #891 and #399 (open). Do not treat publication as fully mitigated. | #1047 (merged, `a25973f`); #398 closed; #891, #399 open |
| P-02 | B12      | Oversized composed review                           | `assertReviewBodyWithinLimit` (`publisher.ts:49,316`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Live publisher must call the same assertion (`publication-sanitization.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Live publisher not built                                |

## 8. Recommended mitigations (proposed, not accepted)

These are defensive recommendations for owner review. None is accepted, scheduled or granted
by this draft.

| ID   | Recommendation                                                                                                            | Relates to       | Status                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------ |
| R-01 | Enable RLS on every tenant table with a CI check before multi-tenant data is stored. Decide whether ADR 0007 is accepted. | S-05, I-05       | Proposed; ADR 0007 Proposed; #310, #311                                              |
| R-02 | Build persist-then-acknowledge with deduplication before any success response. Keep 503 until then.                       | S-01, S-09, D-02 | Planned; #292, #244                                                                  |
| R-03 | Bound webhook body handling: deadlines, concurrency limits, and a documented per-process or shared limit.                 | D-01, S-10       | Planned; #292 (named as gap)                                                         |
| R-04 | Mint installation tokens with the minimum repository and permission scope per call path. Keep rotation dual-key.          | S-06, I-06       | Planned; #279, #280                                                                  |
| R-05 | Load review configuration from the base branch only, with tighten-only policy.                                            | E-03             | Planned; CTR-REQ-023                                                                 |
| R-06 | Build the sandbox before any untrusted repository code runs. No secrets in the sandbox. Egress only through an allowlist. | E-02, E-04       | Planned; #201, #364, #365, #776                                                      |
| R-07 | Put a prompt-injection regression corpus in CI and treat repository text as data.                                         | E-01             | Planned; #853                                                                        |
| R-08 | Get an independent second review of the #1047 sanitizer change, then add tests for any new interpolation point.           | P-01, I-07       | Pending; #1047 second model review (Sol) pending; #891, #399 open; #398 closed       |
| R-09 | Enforce approval and review independence on `main`. This is a policy decision for the owner.                              | S-11             | Known risk; #252, #751. Not changed here.                                            |
| R-10 | Put the same local-target guard inside the fixture loader, or document that programmatic callers own targeting.           | S-08             | Proposed; #1044 is related but not the same control                                  |
| R-11 | Require a verified webhook signature and replay policy for billing webhooks before any live billing channel.              | B-01, E-08       | Planned; E20-F03 (M5)                                                                |
| R-12 | Set a deployment rule that overwrites `X-Forwarded-For` when `TRUST_PROXY` is true.                                       | S-03             | Proposed; E21-F01                                                                    |
| R-13 | Record Temporal TLS and namespace auth in the hosting decision.                                                           | B5               | Planned; Temporal Cloud selected on #437; ADR 0009 is in draft PR #1053 (not merged) |

## 9. Known gaps and unverified items

- The spec §30 and §31 text is unavailable, so no requirement is mapped to those sections (#236).
- ADRs 0008 and 0009 are not on `main`; they are in draft PR #1053. Region, budget, workload,
  availability target and operations owner are still unset. Production trust boundaries
  (ingress topology, TLS termination, sandbox host placement) cannot be stated until those
  parameters and the infrastructure exist. The owner's 2026-11-11 selection (section 2) is a
  decision, not a deployed or implemented control.
- No authorization matrix exists. Role keys are recorded, not enforced.
- PR #1050 (web startup test harness) is merged as `2ae8459`, and #1049 is closed. The cause of the
  original `ENOTEMPTY` cleanup failure in post-merge CI run 42779318892 is not established here. This draft
  makes no causation claim. PR #1050 is test infrastructure, not a security control, so no mitigation status
  in this draft depends on it.
- PRs #1044 (fixture isolation), #1047 (published-text remediation) and #1048 (versioned fingerprints) are
  merged (`4f48acc`, `a25973f`, `75ef490`). #1044 is test and CI infrastructure, not a production control.
  #1047 changes a production control. #1048 includes the untrusted-input parser worker (D-05). Review
  details for all three are in section 11. The #1048 test fix is in unmerged draft #1052.
- The ADR statuses in section 2 must be re-read before any merge that cites them.

## 10. Mapping to planning items

| Planning key                           | Issue                  | State when checked (2026-11-11)                 | Relation                                                                                 |
| -------------------------------------- | ---------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------- |
| CTR-E21-F02-T01                        | #706                   | Open                                            | This document                                                                            |
| CTR-E21-F02-T02                        | #707                   | Open                                            | External penetration test                                                                |
| CTR-E21-F03-T01                        | #708                   | Open                                            | Tenancy suite                                                                            |
| CTR-E21-F04-T01                        | #853                   | Open                                            | Prompt-injection corpus                                                                  |
| CTR-E05-F07-T01                        | #310                   | Open                                            | RLS policies                                                                             |
| CTR-E05-F07-T02                        | #311                   | Open                                            | RLS CI check                                                                             |
| CTR-E04-F01-T02                        | #291                   | Closed, merged via #1042                        | Signature verification                                                                   |
| CTR-E04-F01-T03                        | #292                   | Open                                            | Persist then acknowledge                                                                 |
| CTR-E03-F03-T01                        | #279                   | Open                                            | Token minting                                                                            |
| CTR-E03-F03-T02                        | #280                   | Open                                            | Rotation runbook                                                                         |
| CTR-E03-F02-T03                        | #278                   | Open                                            | Planner permission test                                                                  |
| CTR-E03-F01-T03                        | #756                   | Open                                            | Review permission test                                                                   |
| CTR-E06-F11-T02                        | #339                   | Open                                            | BYOK vault references                                                                    |
| CTR-E08-F01-T01                        | #364                   | Open                                            | Sandbox runner                                                                           |
| CTR-E08-F01-T03                        | #776                   | Open                                            | Isolation suite                                                                          |
| CTR-E08-F02-T01                        | #365                   | Open                                            | Egress allowlist                                                                         |
| CTR-E08-F03-T01                        | #367                   | Open                                            | Fork-PR tool configuration                                                               |
| CTR-E21-F09-T01                        | #856                   | Open                                            | Provider-terms records                                                                   |
| CTR-E21-F07-T02                        | #714                   | Open                                            | Secrets recovery drill                                                                   |
| CTR-E21-F10-T01                        | #717                   | Open                                            | Incident tooling                                                                         |
| CTR-E21-F12-T01                        | #722                   | Open                                            | Fairness and concurrency                                                                 |
| CTR-E21-F05-T02                        | #710                   | Open                                            | Chaos tests                                                                              |
| (ADR 0007 tracking)                    | #925                   | Closed                                          | ADR 0007 remains Proposed                                                                |
| Fixture loader                         | #685                   | Closed                                          | See S-08 and the note below                                                              |
| Fixture isolation                      | #1044                  | Merged (`4f48acc`)                              | Test and CI infrastructure, not a production control (S-08)                              |
| Publication remediation                | #1047                  | Merged (`a25973f`); review status in section 11 | Sanitizer change; review gap in section 11 (P-01, I-07)                                  |
| Published-text issue                   | #398                   | Closed                                          | Closed issue; remediation status depends on #1047 review                                 |
| Finding fingerprints                   | #1048                  | Merged (`75ef490`); review status in section 11 | Untrusted-input parser worker; see D-05                                                  |
| Fingerprint test fix                   | #1052                  | Open, draft (`0c95148`); not on `main`          | Section 11 (#1048 review record)                                                         |
| Web test harness                       | #1049, #1050           | #1049 closed; #1050 merged                      | Test infrastructure, not a security control                                              |
| Hosting and Temporal decision and ADRs | #268, #437, #1053 (PR) | Open, draft                                     | Owner selection on #268 and #437; ADRs 0008 and 0009 in #1053, not on `main` (section 2) |
| Source-input task                      | #236                   | Open                                            | Spec v1.2 import                                                                         |
| Second identity and ruleset            | #252, #751             | Open                                            | Known risk S-11                                                                          |

Note on #685. PR #1045 merged to `main` as `50f222d`. The issue was reopened while the post-merge CI hold
was open. The post-merge CI run (42779318892) had failed during cleanup of a web startup test, with an
`ENOTEMPTY` error reported at `apps/web/test/startup-guard.test.ts:423` (line number at `50f222d`). PR #1050 merged as `2ae8459`. The main CI,
CodeQL and Images runs on `2ae8459` succeeded (42818745214, 42818745265, 42818745199). #685 and #1049 are
now closed. The cause of the original `ENOTEMPTY` failure is not established in this draft.

## 11. Review record and human security gate

**Required, not satisfied.** The issue acceptance criterion "Reviewed by security" cannot be
met by the implementing agent or by model reviews. Per the owner's instruction on #706
(comment 6615782599, 2026-11-03), an independent human security review is required. The
draft-preparation comment (6767326962, 2026-11-10) authorizes this draft only and says it
does not satisfy the acceptance criteria.

**Review provenance (checked 2026-11-11).** Two kinds of record are kept apart. The first is a
GitHub platform observation. The merged heads of #1044 (`7871b72`), #1047 (`40e3cd4`) and #1048
(`f0322d8`) carry no GitHub APPROVED review. On #1047's merged head, GitHub records a COMMENTED
review from the owner identity. An older bot review on an earlier head is not an approval. The
second is the independent model reviews, taken from the coordinator's records. They are not
GitHub approvals.

- **#1044** (merged as `4f48acc`): the root closure comment on #313
  (https://github.com/CompleteTech-Review/completetech-review-engine/issues/313#issuecomment-6783287291)
  reports that both independent model reviewers found zero issues on head `7871b72`. The same
  comment says the merged tree matches the reviewed tree.
- **#1047** (merged as `a25973f`) merged without the required review pair. An Opus review of the
  source after merge reports zero findings on `40e3cd4`. The second review (Sol) is pending.
- **#1048** (merged as `75ef490`) merged without the required review pair. Opus accepted the
  technical criteria on `f0322d8` and raised two test and metadata findings. The test fix is in
  draft PR #1052 (head `0c95148`, open, not merged). #1052 changes only
  `packages/review/test/fingerprint-anchor.test.ts`. The metadata item is recorded as fixed; where
  that fix lives was not traced in this draft. The second review (Sol) is pending.

Model reviews are not human approval. The root review-incident records are retained by the
coordinator. This section does not claim that the code is unimplemented or security-approved.

| Item                                                        | Status                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Independent human security reviewer                         | **Pending.** Not named. Must not be the author or an implementing agent.                                                                                                                                                                                                                                                                     |
| Reviewed commit SHA                                         | **Pending**                                                                                                                                                                                                                                                                                                                                  |
| Review date                                                 | **Pending**                                                                                                                                                                                                                                                                                                                                  |
| Findings and disposition                                    | **Pending**                                                                                                                                                                                                                                                                                                                                  |
| Model technical reviews (two independent)                   | **Partly recorded.** #1044: both reviewers, zero findings on `7871b72` (#313 closure comment). #1047: Opus, zero findings on `40e3cd4`, after merge. #1048: Opus accepted the technical criteria on `f0322d8` with two findings; the test fix is in draft #1052. The second review (Sol) for #1047 and #1048 is pending. Not human approval. |
| Acceptance criterion "Every trust boundary has mitigations" | **Not satisfied.** Several boundaries have only planned controls (section 5).                                                                                                                                                                                                                                                                |
| Acceptance criterion "Reviewed by security"                 | **Not satisfied**                                                                                                                                                                                                                                                                                                                            |

Rules for completion:

- Do not tick either acceptance criterion from this draft.
- Do not close #706 until the human review is recorded at a SHA and all normal gates pass.
- Do not treat section 8 as accepted until the owner decides.

## 12. Verification of this document

- Source references were checked by reading the cited files at `75ef490`. Line numbers
  refer to `75ef490`. Between `2ae8459` and `75ef490`, `sanitize.ts`, `publisher.ts`,
  `fingerprint.ts`, the review fingerprint modules and the db test harness changed. The
  references into changed files were re-read in this refresh. The `apps/`, `packages/config`
  and migration sources were unchanged since `2ae8459` (`git diff`), so their references
  carry over.
- Ruleset settings in S-11 were checked against the checked-in file
  `.github/rulesets/main-protection.json` (`required_approving_review_count` 0,
  `require_code_owner_review` false, `bypass_actors` empty). They were not checked against the
  live GitHub ruleset. Not re-read in this refresh: the planner GitHub App permission split, and
  the observability and provider-terms statements. Those are carried over from the 2026-11-10
  draft and are marked as such where they appear.
- Issue and PR states were read from the GitHub API on 2026-11-11 (section 10 and section 11).
  The API does not list issue comment history, so the human review record is not verified here.
- Markdown format: Prettier check on this file (see the pull request for the exact command and output).
- Links: the repository has no link checker. Internal references are to files in this
  repository. Issue and PR numbers were checked against GitHub.
- No runtime test was added. This is a documentation-only change.
- The fingerprint parser worker (D-05) was read as source only. No test was run for this change
  and no probe was made. The review provenance in section 11 comes from GitHub's reviews API and
  from the coordinator's records. The GitHub reviews were read directly. The coordinator's model
  review records and the #313 comment were read as text and are not independently verified here.

## 13. Change control and rollback

- Change: one Markdown file refreshed. No code, config, migration, workflow, ruleset, CODEOWNERS or
  ADR status changes.
- Rollback: revert the commit. Nothing else depends on this document.
- Future edits: update the baseline SHA in the header and the section 5 and 7 tables
  together. Re-verify any "implemented" statement against the new baseline.
