# Requirements register

Manifest v1 · sha256 `c80c8cb7805f`

| ID | Group | Requirement | Covered by tasks |
| --- | --- | --- | --- |
| CTR-REQ-001 | §37 | The app installs for a selected repository and can authenticate, ingest and trace a PR review to a specific head SHA. | 21 |
| CTR-REQ-002 | §37 | Exactly 30 specialist definitions are available, each with stated scope, specialist tools, outputs and model workflow configuration. | 184 |
| CTR-REQ-003 | §37 | The router selects relevant agents and cannot omit organization-mandatory review disciplines. | 12 |
| CTR-REQ-004 | §37 | Agents support model-specific sequential and parallel turns, fresh and continued context, and bounded incremental reruns. | 11 |
| CTR-REQ-005 | §37 | Admins can add approved endpoints, assign models to agents, set budgets and delegate only permitted model choices. | 14 |
| CTR-REQ-006 | §37 | Model aliases are validated; a model that is not available to a tenant is unavailable in the workflow builder or clearly blocked. | 10 |
| CTR-REQ-007 | §37 | Optional customer API-key, provider-sanctioned runtime and self-hosted connections never become prerequisites for paid managed reviews. | 2 |
| CTR-REQ-008 | §37 | GitHub publishing generates valid diff-line suggestions and consolidated reviews with a truthful completion status. | 6 |
| CTR-REQ-009 | §37 | Model votes, agent decisions and native GitHub review events are represented distinctly. | 13 |
| CTR-REQ-010 | §37 | Every agent has a status card; each model step shows context mode, findings, vote, latency and cost. | 5 |
| CTR-REQ-011 | §37 | Billing can be fully disabled while end-to-end tests run with mock inference and seeded entitlements. | 9 |
| CTR-REQ-012 | §37 | A paid customer can use platform-managed inference without supplying an AI subscription or model API key. | 7 |
| CTR-REQ-013 | §37 | GitHub Marketplace purchase, change, cancellation, trial and reconciliation work once the listing is eligible. | 17 |
| CTR-REQ-014 | §37 | External hosted checkout (when configured) supports payment methods without storing raw card details. | 10 |
| CTR-REQ-015 | §37 | Usage and review units reconcile idempotently across retries, refunds, plan changes and partial model failures. | 29 |
| CTR-REQ-016 | §37 | Budgets and quotas are enforced at admission and at runtime; exhaustion never produces an inaccurate approval. | 26 |
| CTR-REQ-017 | §37 | Provider failure, lost webhooks, stale commits and agent failures are observable and recoverable. | 30 |
| CTR-REQ-018 | §37 | Security and access controls prevent cross-tenant leaks, prompt-injection privilege escalation and unsafe execution of untrusted code. | 20 |
| CTR-REQ-019 | §37 | A phased production rollout includes load, security, recovery, billing, provider-terms and review-quality tests. | 18 |
| CTR-REQ-020 | §37 v1.1 | Webhooks are acknowledged within 10 seconds; failed deliveries are redelivered by the reconciler; duplicates are idempotent by delivery ID. | 10 |
| CTR-REQ-021 | §37 v1.1 | All five marketplace_purchase actions are handled with effective-dated entitlements; Marketplace tests run against stubbed endpoints. | 10 |
| CTR-REQ-022 | §37 v1.1 | Repositories that use merge queues receive the aggregate check on merge-group commits. | 5 |
| CTR-REQ-023 | §37 v1.1 | Repository configuration is read from the base branch; a pull request cannot change its own review policy. | 10 |
| CTR-REQ-024 | §37 v1.1 | All 30 agents are manifests that pass the conformance test; fused runs preserve per-agent attribution. | 165 |
| CTR-REQ-025 | §37 v1.1 | Every finding carries an evidence level; model_inferred findings cannot block by default. | 24 |
| CTR-REQ-026 | §37 v1.1 | The evaluation harness runs in CI; prompt, model, manifest and workflow changes cannot merge with a precision regression; metrics are reported per preset. | 20 |
| CTR-REQ-027 | §37 v1.1 | Inline comments respect the noise budget; fingerprints are never re-posted on later pushes. | 7 |
| CTR-REQ-028 | §37 v1.1 | Published text is sanitized (mentions, external images, non-allowlisted links, raw HTML). | 5 |
| CTR-REQ-029 | §37 v1.1 | GitHub reviews default to COMMENT; APPROVE and REQUEST_CHANGES require organization opt-in, are path-scoped and are dismissed or superseded on new pushes. | 6 |
| CTR-REQ-030 | §37 v1.1 | Incomplete states under fail-closed can be overridden only by authorized roles, with an audit record. | 14 |
| CTR-REQ-031 | §37 v1.1 | No subscription-backed connector is enabled unless the provider's terms permit it; Anthropic models are served through API keys or supported cloud providers. | 7 |
| CTR-REQ-032 | §37 v1.1 | Customers see a review-unit quote before a run starts. | 3 |
| CTR-REQ-033 | §37 v1.1 | Untrusted code, including repository-controlled tool configuration, runs only in microVM- or gVisor-class isolation without secrets. | 7 |
| CTR-REQ-034 | §37 v1.2 | The review app and the planner app are separate GitHub Apps; the review app holds no issue, milestone or Project write permission. | 8 |
| CTR-REQ-035 | §37 v1.2 | A Tech Writer session asks at most three questions per round, labels options with reasons and records how answers change the engaged specialists. | 34 |
| CTR-REQ-036 | §37 v1.2 | Every draft scope is checked by a verifier-tier model from a different vendor; contradictions are fixed and unsupported statements are marked proposed. | 4 |
| CTR-REQ-037 | §37 v1.2 | The specialist count in each draft equals the number of specialists that asked a question or made a recommendation. | 4 |
| CTR-REQ-038 | §37 v1.2 | Nothing beyond comments is created until a user with write access approves a specific draft version; other approvals are rejected and audited. | 8 |
| CTR-REQ-039 | §37 v1.2 | Plan creation is idempotent: no duplicate issues, edges, milestones, fields or views, and no existing view is overwritten. | 6 |
| CTR-REQ-040 | §37 v1.2 | Every created object is read back before the receipt is posted; the receipt's counts match the approved draft. | 7 |
| CTR-REQ-041 | §37 v1.2 | Each decided requirement maps to at least one task, and each task traces to a requirement or a specialist's operational need. | 7 |
| CTR-REQ-042 | §37 v1.2 | Agents in a linked issue's Specialists field are added to the routing floor and never remove an agent. | 4 |
| CTR-REQ-043 | Outcome | Thirty named specialist disciplines defined as versioned manifests on one shared runtime. | 185 |
| CTR-REQ-044 | Outcome | One orchestrator control plane with risk-aware, cost-aware routing and a centralized dashboard. | 20 |
| CTR-REQ-045 | Outcome | Per-agent multi-turn, multi-model sequences: fresh or continued context, independent review, consensus, arbitration and remediation. | 36 |
| CTR-REQ-046 | Outcome | Admin-approved model catalogs, fine-grained permissions and extensible provider adapters with capability verification. | 14 |
| CTR-REQ-047 | Outcome | Three inference sourcing patterns (managed, BYOK, self-hosted); subscription runtimes only where terms permit. | 13 |
| CTR-REQ-048 | Outcome | Four optional billing modes: disabled, GitHub Marketplace, external hosted checkout and enterprise invoice. | 12 |
| CTR-REQ-049 | Outcome | Strong security boundaries, authenticated publishing, evidence-based findings, auditability and an explicit incomplete status. | 24 |
| CTR-REQ-050 | Outcome | Measurable review quality: an evaluation gate before changes merge and a noise budget on what reaches the pull request. | 16 |
| CTR-REQ-051 | Outcome | Deterministic decisions: policy computes blocking and readiness from findings with evidence levels. | 2 |
| CTR-REQ-052 | Outcome | Approval-gated planning: the Tech Writer writes to GitHub only after write-access approval and reads back everything. | 14 |
| CTR-REQ-053 | §38 | Decide the launch market (default: security-sensitive and regulated engineering teams). | 1 |
| CTR-REQ-054 | §38 | Decide the launch providers for managed inference (default: two vendors plus one open-weights path). | 1 |
| CTR-REQ-055 | §38 | Decide whether APPROVE ships in v1 (default: no; COMMENT plus a required aggregate check). | 1 |
| CTR-REQ-056 | §38 | Confirm the product and organization name (default: CompleteTech Review, CompleteTech-Review). | 1 |
| CTR-REQ-057 | §38 | Confirm Tech Writer delivery (default: M4, as an optional separate planner app). | 1 |
| CTR-REQ-058 | §38 | Decide Tech Writer pricing (default: fixed planning-unit quote per session). | 3 |
| CTR-OPS-001 | Operational need | Program governance: charter, glossary, register, ADRs, Definition of Ready and Done. | 15 |
| CTR-OPS-002 | Operational need | Planning-system integrity: approved manifest, taxonomy, views, reconciler and milestone gates. | 28 |
| CTR-OPS-003 | Operational need | Developer platform: monorepo, CI, environments, migrations and releases. | 20 |
| CTR-OPS-004 | Operational need | Supply-chain hygiene on CompleteTech's own repositories. | 4 |
| CTR-OPS-005 | Operational need | Customer documentation and support readiness. | 4 |
| CTR-OPS-006 | Operational need | Legal and privacy readiness: privacy notice, DPA and provider-terms records. | 8 |
