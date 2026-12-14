# CompleteTech Review — Program Charter

<!-- ctr-key: CTR-E01-F01-T01 -->
<!-- Level 1 source of truth. Changes require a pull request reviewed by the owner. -->

- **Status:** Active
- **Owner:** CompleteTech LLC
- **Product:** CompleteTech Review (`CompleteTech-Review`)
- **Version:** 1.0
- **Source sections:** Product Spec v1.2 §1, §1A, §18A, §36

## 1. Purpose

CompleteTech Review is a multi-agent code review platform for GitHub pull requests.
It gives engineering teams a review that is broader than a single reviewer, states
the evidence behind every finding, and refuses to block a merge on an unverified
model opinion.

The product exists to make expert review capacity available to teams that cannot
staff every discipline, without hiding how a conclusion was reached.

## 2. Target users and launch focus

The launch market is **security-sensitive and regulated engineering teams** —
organizations that already require review evidence, auditability and tenant
isolation. This is the recommended default in ADR-0001 and remains proposed until
the owner accepts it.

Primary users:

- engineering leads and platform teams who configure review policy;
- developers who read findings and fix them;
- security and compliance reviewers who need an audit trail;
- engineering managers who buy and monitor the service.

## 3. Scope (v1)

In scope:

- a GitHub App that reviews pull requests and publishes findings and one
  consolidated review;
- thirty specialist review agents defined as versioned manifests on one runtime;
- a model gateway with platform-managed inference, BYOK and self-hosted
  connections, subject to provider terms;
- risk-aware, cost-aware routing with organization-mandatory disciplines;
- an evidence layer, finding fingerprints, arbitration and a noise budget;
- review-unit budgets and a usage ledger, with billing disabled by default;
- GitHub Marketplace, external hosted checkout and enterprise-invoice billing
  modes;
- an operator dashboard for reviews, policy, models, usage and audit;
- an optional Tech Writer planner app that writes to GitHub only after a
  write-access approval;
- an evaluation harness that gates prompt, model, manifest and workflow changes.

Out of scope for v1:

- replacing human approval or auto-merging code;
- autonomous code changes outside an approved planner write;
- executing untrusted repository code outside the sandbox;
- source control providers other than GitHub;
- multi-region or multi-cloud active-active deployment;
- model training or fine-tuning on customer code.

## 4. Operating principles

1. **Evidence over assertion.** A blocking finding carries a tool-verified or
   runtime-verified evidence level. Model-inferred findings are advisory by
   default.
2. **Never merge red.** Required checks, unresolved conflicts and unmet acceptance
   criteria block a merge; reviewers do not bypass protection.
3. **Least privilege.** The review app cannot write issues, milestones or Projects.
   The planner app writes only after an approval bound to a draft version.
4. **Tenant isolation by construction.** Queries, storage, caches, logs, queues and
   identity claims are scoped to a tenant; cross-tenant access is a security defect.
5. **Show the price before the work.** A review-unit quote is visible before a run
   starts, and budgets are enforced at admission and at runtime.
6. **Say "incomplete" when incomplete.** A failed or partial run reports an
   incomplete status rather than an inaccurate approval.
7. **Small, reviewed changes.** Work lands through pull requests with independent
   review and recorded evidence.

## 5. Success metrics

Quality metrics follow §18A and are measured per agent and per preset:

- finding precision and developer acceptance rate;
- comments per pull request and the false-block rate;
- evaluation trends across prompt, model, manifest and workflow changes;
- share of blocking findings with tool-verified or runtime-verified evidence;
- time to first review (p50 and p95) and review completion rate.

Milestone exit gates follow §36. The program advances only when the gate issue is
closed with evidence:

| Gate | Outcome                                                                                                      | Tracking |
| ---- | ------------------------------------------------------------------------------------------------------------ | -------- |
| M0   | Mocked review end to end on a sandbox repository, traced to a head SHA                                       | #256     |
| M1   | Accurate inline suggestions on the platform's own pull requests; baseline precision and cost per PR recorded | #257     |
| M2   | Two real providers plus mock pass conformance; independent review demonstrable                               | #258     |
| M3   | All 30 agents pass manifest conformance and a per-agent evaluation floor                                     | #748     |
| M4   | Organization policy cannot be bypassed; Tech Writer writes only after approval and reads back                | #749     |
| M5   | No double charge; cancel, upgrade, refund and retry scenarios pass                                           | #259     |
| M6   | SLO and security acceptance gates met                                                                        | #260     |
| M7   | Marketplace listing approved; purchase flow verified with stubbed endpoints and live events                  | #261     |

M0 has a [reported sandbox mock-run receipt](https://github.com/CompleteTech-Review/completetech-review-engine/issues/256#issuecomment-6596661596)
using the dry-run pipeline merged in [#919](https://github.com/CompleteTech-Review/completetech-review-engine/pull/919).
The receipt is partial evidence: the gate-blocking items and final receipt remain
subject to #256; it does not close M0. The original spec and figures remain
unavailable as recorded in the [source register](03-register.md).

Numeric thresholds for the quality metrics are set with the evaluation plan and
may only tighten without an owner decision. A regression against the agreed floor
blocks the change that caused it.

## 6. Decision rights and change control

- The owner accepts or rejects ADRs and changes to this charter.
- Maintainers merge code after independent review and green required checks.
- Security-sensitive changes (`risk:security`) need a security review before merge.
- Changes to this charter, the glossary, the register or an accepted ADR require a
  pull request reviewed by the owner.
- Spec and figure edits require a version bump and an ADR when behaviour changes.
- The approved planning manifest changes only through a pull request, and approvals
  bind to a manifest version (see `docs/governance/03-register.md`).

## 7. Related documents

- `docs/governance/02-glossary.md`
- `docs/governance/03-register.md`
- `docs/governance/definition-of-ready.md`
- `docs/governance/definition-of-done.md`
- `docs/adr/README.md`
