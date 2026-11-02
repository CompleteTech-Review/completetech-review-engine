# Taxonomy

Applied by `scripts/ctr_plan.py apply`. Created only when missing; never renamed or deleted.

## Issue types (organization)

| Type | Description | Color |
| --- | --- | --- |
| Program | The root of a program's hierarchy | purple |
| Epic | A large outcome made of features | blue |
| Feature | A deliverable capability | green |
| Task | About one pull request of work | gray |
| Bug | An unexpected problem or behavior | red |
| Spike | A time-boxed investigation | yellow |

## Labels (repository)

### `type:`

| Label | Description | Color |
| --- | --- | --- |
| `type:program` | Program root issue | #005ADD |
| `type:epic` | Epic: a large outcome made of features | #005ADD |
| `type:feature` | Feature: a deliverable capability | #005ADD |
| `type:task` | Task: about one pull request of work | #005ADD |
| `type:bug` | Defect | #005ADD |
| `type:spike` | Time-boxed investigation | #005ADD |
| `type:chore` | Setup or maintenance work | #005ADD |
| `type:docs` | Documentation | #005ADD |
| `type:adr` | Architecture decision record | #005ADD |

### `area:`

| Label | Description | Color |
| --- | --- | --- |
| `area:governance` | Program governance, planning and process | #E0F4FF |
| `area:platform-ci` | Monorepo, CI and developer platform | #E0F4FF |
| `area:github-apps` | Review and planner GitHub Apps | #E0F4FF |
| `area:webhooks` | Webhook ingestion and delivery reliability | #E0F4FF |
| `area:data` | Postgres schema, migrations and storage | #E0F4FF |
| `area:model-gateway` | Model registry, gateway and providers | #E0F4FF |
| `area:orchestrator` | Review orchestrator lifecycle | #E0F4FF |
| `area:routing` | Diff analysis and agent routing | #E0F4FF |
| `area:evidence` | Evidence normalization and storage | #E0F4FF |
| `area:sandbox` | Tier 0 sandbox and egress proxy | #E0F4FF |
| `area:agents` | Specialist agent manifests and runtime | #E0F4FF |
| `area:findings` | Findings, decisions and consensus | #E0F4FF |
| `area:publisher` | GitHub review and check publishing | #E0F4FF |
| `area:eval` | Evaluation harness and review quality | #E0F4FF |
| `area:workflows` | Durable workflow engine and presets | #E0F4FF |
| `area:ledger` | Review units, budgets and usage ledger | #E0F4FF |
| `area:policy` | Policy, governance and configuration as code | #E0F4FF |
| `area:dashboard` | Dashboard and UX | #E0F4FF |
| `area:planner` | Tech Writer planner app | #E0F4FF |
| `area:action` | Companion GitHub Action | #E0F4FF |
| `area:billing` | Billing and entitlements | #E0F4FF |
| `area:security` | Security, privacy and access control | #E0F4FF |
| `area:tenancy` | Tenant isolation | #E0F4FF |
| `area:observability` | Telemetry, SLOs and alerting | #E0F4FF |
| `area:infra` | Environments and infrastructure | #E0F4FF |
| `area:marketplace` | GitHub Marketplace launch | #E0F4FF |
| `area:docs` | Customer documentation and support | #E0F4FF |

### `scope:`

| Label | Description | Color |
| --- | --- | --- |
| `scope:core` | Required for v1 | #64748B |
| `scope:stretch` | Optional; can move to a later milestone | #64748B |

### `needs:`

| Label | Description | Color |
| --- | --- | --- |
| `needs:input` | Waiting on an external input | #FFC300 |
| `needs:decision` | Waiting on an owner decision | #FFC300 |
| `needs:adr` | Needs an ADR before work proceeds | #FFC300 |
| `needs:owner` | No accountable owner yet | #FFC300 |
| `needs:design` | Needs a design first | #FFC300 |
| `needs:manual-step` | Needs a step the API cannot do | #FFC300 |

### `risk:`

| Label | Description | Color |
| --- | --- | --- |
| `risk:high` | Fail-closed path or irreversible effect | #001F3F |
| `risk:medium` | Moderate delivery or technical risk | #A87C00 |
| `risk:low` | Low delivery or technical risk | #A87C00 |
| `risk:security` | Auth, secrets, sandbox, prompt injection, tenancy or planner writes | #A87C00 |
| `risk:cost` | Model spend or the usage ledger | #A87C00 |
| `risk:compliance` | Billing, Marketplace rules, privacy or data deletion | #A87C00 |
| `risk:external-dependency` | Depends on a party outside CompleteTech | #A87C00 |

### `impact:`

| Label | Description | Color |
| --- | --- | --- |
| `impact:customer` | Customer-facing behavior | #0081ED |
| `impact:revenue` | Revenue and billing | #0081ED |
| `impact:quality` | Review quality | #0081ED |
| `impact:cost` | Cost to serve | #0081ED |
| `impact:compliance` | Legal or regulatory | #0081ED |
| `impact:platform` | Internal platform capability | #0081ED |

### `source:`

| Label | Description | Color |
| --- | --- | --- |
| `source:spec-v1.2` | From Product Spec v1.2 | #E2E8F0 |
| `source:figure` | From the Unified v1 figures | #E2E8F0 |
| `source:mockup` | From the Tech Writer mockups | #E2E8F0 |
| `source:design-review` | From the Oct 31, 2026 design review | #E2E8F0 |
| `source:alignment-review` | From the Nov 1, 2026 alignment review | #E2E8F0 |

### `handoff:`

| Label | Description | Color |
| --- | --- | --- |
| `handoff:security-review` | Needs a security review | #00A7FD |
| `handoff:design-review` | Needs a design review | #00A7FD |
| `handoff:legal-review` | Needs a legal review | #00A7FD |
| `handoff:ops` | Hands off to operations | #00A7FD |

### `triage:`

| Label | Description | Color |
| --- | --- | --- |
| `triage:reconcile` | Drift found by the reconciler | #1E3A8A |
| `triage:duplicate` | Duplicate of another item | #1E3A8A |
| `triage:declined` | Declined with a recorded reason | #1E3A8A |

### `priority:`

| Label | Description | Color |
| --- | --- | --- |
| `priority:p0` | Mirror of the Priority field (P0); set by automation | #001F3F |
| `priority:p1` | Mirror of the Priority field (P1); set by automation | #1E3A8A |
| `priority:p2` | Mirror of the Priority field (P2); set by automation | #0081ED |
| `priority:p3` | Mirror of the Priority field (P3); set by automation | #64748B |

### `status:`

| Label | Description | Color |
| --- | --- | --- |
| `status:needs-triage` | Mirror of the Status field (Needs triage); set by automation | #FFC300 |
| `status:backlog` | Mirror of the Status field (Backlog); set by automation | #E2E8F0 |
| `status:ready` | Mirror of the Status field (Ready); set by automation | #E2E8F0 |
| `status:in-progress` | Mirror of the Status field (In progress); set by automation | #E2E8F0 |
| `status:in-review` | Mirror of the Status field (In review); set by automation | #E2E8F0 |
| `status:done` | Mirror of the Status field (Done); set by automation | #E2E8F0 |

## Milestones

### M0 Foundations

Deliverables: Monorepo and CI; development GitHub Apps (review and planner, created under CompleteTech-Review); webhook ingestion with signature checks, delivery dedupe and the redelivery reconciler; tenants and installations; PR snapshots; mock model gateway; publisher dry-run; billing disabled; ledger skeleton

Exit gate: Mocked review end-to-end on a sandbox repository, traced to the head SHA

### M1 Vertical slice

Deliverables: ThreatSentinel, SupplyShield, PipelineGuard, TestPilot and ShipReady with Tier 0 tools; one real provider plus mock; consolidated review and aggregate check; finding fingerprints; incremental re-review; evaluation harness baseline

Exit gate: Accurate inline suggestions on the platform's own PRs; baseline precision and cost per PR recorded

### M2 Workflows and models

Deliverables: Temporal workflows; model registry with tier aliases; independent dual review, consensus and arbitration; reservations and review-unit quotes; debounce and supersede

Exit gate: Two real providers plus mock pass conformance tests; independence rule enforced

### M3 Agent breadth

Deliverables: Remaining 25 agents as manifests, each with review and interview rubrics; companion GitHub Action and evidence ingestion; full routing table; agent fusion

Exit gate: All 30 agents pass manifest conformance and a per-agent evaluation floor

### M4 Governance and UX

Deliverables: Dashboard, agent cards, model timeline, policy editor, presets, validated YAML/JSON editor, configuration as code, audit; Tech Writer (planner app: interview, draft scope with verifier check, approval gate, write-and-verify saga, receipt, planning-session dashboard); drag-and-drop builder last

Exit gate: Organization policy cannot be bypassed, including through repository configuration (base-branch tests); a Tech Writer plan is created only after write-access approval and passes full read-back on a sandbox repository

### M5 Commerce

Deliverables: Stripe hosted checkout and billing portal, review units and planning units, entitlement gates, manual enterprise grants

Exit gate: No double charge; cancel, upgrade, refund and retry tests pass

### M6 Production quality

Deliverables: Scale, tenancy, cost safety, fallback, security review, chaos tests, retention and restore drills, SLOs

Exit gate: SLO and security acceptance gates met

### M7 Marketplace launch

Deliverables: Verified publisher, 100+ installations, paid plans, all five purchase actions, setup/authorization flow

Exit gate: Listing approved; purchase flow verified with stubbed endpoints and live events

## Project fields

| Field | Type | Options |
| --- | --- | --- |
| Status | single select (built-in) | Needs triage (Not yet classified); Backlog (Triaged, not yet scheduled); Ready (Unblocked and in the current or next milestone); In progress (Being worked); In review (In review or acceptance); Done (Accepted and closed) |
| Priority | single select | P0 (Zero float to the M0 or M1 exit gate, or blocks three or more items in other features); P1 (Required by its own milestone's exit gate or the next one); P2 (In its milestone's deliverables, not gate-critical); P3 (Stretch scope: movable without breaking a gate) |
| Readiness | single select | Ready (Owner, scope, acceptance criteria and prerequisites in place); Needs input (A decision, ADR, account or external input is missing); Blocked (Has an open blocked-by link) |
| Readiness Note | text | — |
| Level | single select | Program (Program root); Epic (Epic); Feature (Feature); Task (Task) |
| Size | single select | XS (Under a day (relative, proposed)); S (About a day (relative, proposed)); M (Two to three days (relative, proposed)); L (About a week (relative, proposed)); XL (More than a week; consider splitting) |
| Agent Group | single select | A Product & frontend (Agents 01-07); B Backend & data (Agents 08-09); C Security & privacy (Agents 10-11); D Performance & QA (Agents 12-17); E Delivery & ops (Agents 18-23); F Governance & final (Agents 24-30); Platform (Shared agent runtime and catalog work) |
| Claim Status | single select | verified (Fact read back from GitHub); proposed (Planned work); assumption (From the seed WBS, not 06 Roadmap) |
| Key | text | — |
| Start date | date | — |
| Target date | date | — |

## Saved views

| View | Stage | Layout | Filter | Group | Sort |
| --- | --- | --- | --- | --- | --- |
| Program & Hierarchy | V1 | table | `` | Parent issue | Key asc |
| Milestone Plan | V1 | table | `is:open` | Milestone | Priority asc |
| Status Board | V1 | board | `` | columns: Status | Priority asc |
| Triage Inbox | V1 | table | `label:"status:needs-triage"` | — | — |
| Priority & Readiness | V1 | table | `is:open` | Readiness | Priority asc |
| Blocked & Needs Input | V1 | table | `readiness:Blocked,"Needs input" is:open` | — | Priority asc |
| Review & Acceptance | V1 | table | `status:"In review"` | — | Priority asc |
| Decomposition QA | V2 | table | `level:Epic,Feature is:open` | Level | — |
| Taxonomy Audit | V2 | table | `no:priority is:open` | — | — |
| Agent Groups | V2 | table | `label:"area:agents"` | Agent Group | Key asc |
| Risk & Compliance | V2 | table | `label:"risk:security","risk:compliance","risk:high" is:open` | Milestone | — |
| Cross-Area Handoffs | V2 | table | `label:"handoff:security-review","handoff:design-review","handoff:legal-review","handoff:ops" is:open` | — | — |
| Ownerless Work | V2 | table | `no:assignee is:open` | — | Priority asc |
| Evaluation Gate | V2 | table | `label:"area:eval"` | Milestone | — |
| Roadmap | V2 | roadmap | `is:open` | — | — |
