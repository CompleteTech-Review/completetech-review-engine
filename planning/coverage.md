# Coverage matrix

Every requirement maps to at least one task, and every task traces to a requirement or operational need.

## CTR-REQ-001: The app installs for a selected repository and can authenticate, ingest and trace a PR review to a specific head SHA.

- `CTR-E01-F08-T01` M0 exit gate: mocked review end to end on a sandbox repository, traced to the head SHA
- `CTR-E03-F01-T01` Review app manifest as code
- `CTR-E03-F01-T02` Register the development review app under CompleteTech-Review
- `CTR-E03-F01-T03` Permission test: the review app cannot write issues, milestones or Projects
- `CTR-E03-F03-T01` App JWT and installation-token minting with a per-installation cache
- `CTR-E03-F03-T02` Private-key and webhook-secret rotation runbook with dual-key support
- `CTR-E03-F04-T01` installation created, deleted, suspended and unsuspended update tenant state
- `CTR-E03-F04-T02` installation_repositories added and removed update repository scope
- `CTR-E03-F04-T03` Identity changes: installation_target renamed; repository renamed, transferred or deleted
- `CTR-E03-F05-T01` GitHub user-to-server OAuth login for the dashboard
- `CTR-E03-F05-T02` Permission snapshot: which installations and repositories a user can access
- `CTR-E03-F05-T03` Session security: rotation, revocation and CSRF protection
- `CTR-E03-F05-T04` github_app_authorization revoked invalidates user-to-server tokens
- `CTR-E05-F01-T01` Migrations: Tenant, Organization, Repository, Installation, Member, Role
- `CTR-E05-F01-T02` Migrations: PolicyVersion and RepositoryConfigSnapshot
- `CTR-E05-F02-T01` Migrations: WebhookDelivery, DeliveryReconciliation, PullRequest, CommitSnapshot, ReviewRun
- `CTR-E05-F02-T02` Migrations: ContextSnapshot, ToolExecution, EvidenceArtifact, ModelInvocation
- `CTR-E07-F01-T01` PR snapshot service: diff, files and head SHA into CommitSnapshot
- `CTR-E07-F01-T02` Mock review run: one mock agent through the mock gateway
- `CTR-E07-F01-T03` Publisher dry-run: rendered review and check payload stored, traceable to the head SHA
- `CTR-E07-F01-T04` End-to-end test on the sandbox repository

## CTR-REQ-002: Exactly 30 specialist definitions are available, each with stated scope, specialist tools, outputs and model workflow configuration.

- `CTR-E01-F08-T04` M3 exit gate: all 30 agents pass manifest conformance and a per-agent evaluation floor
- `CTR-E12-F02-T01` [10 ThreatSentinel] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F02-T02` [10 ThreatSentinel] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F02-T03` [10 ThreatSentinel] Tier 0 baseline: Semgrep, Gitleaks, threat-model template
- `CTR-E12-F02-T04` [10 ThreatSentinel] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F03-T01` [21 SupplyShield] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F03-T02` [21 SupplyShield] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F03-T03` [21 SupplyShield] Tier 0 baseline: OSV-Scanner, Dependency Review API, Trivy (filesystem), Syft
- `CTR-E12-F03-T04` [21 SupplyShield] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F04-T01` [18 PipelineGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F04-T02` [18 PipelineGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F04-T03` [18 PipelineGuard] Tier 0 baseline: actionlint, zizmor, Hadolint, Actions run history
- `CTR-E12-F04-T04` [18 PipelineGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F05-T01` [16 TestPilot] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F05-T02` [16 TestPilot] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F05-T03` [16 TestPilot] Tier 0 baseline: changed-code-to-test mapping, existing check-run results
- `CTR-E12-F05-T04` [16 TestPilot] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F06-T01` [30 ShipReady] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F06-T02` [30 ShipReady] Deterministic readiness aggregation (policy function)
- `CTR-E12-F06-T03` [30 ShipReady] Readiness narrative and specialist coverage summary
- `CTR-E12-F06-T04` [30 ShipReady] Required checks and rulesets inspection
- `CTR-E12-F06-T05` [30 ShipReady] Golden-corpus cases and evaluation floor
- `CTR-E15-F01-T01` [01 SpecTrace] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F01-T02` [01 SpecTrace] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F01-T03` [01 SpecTrace] Tier 0 baseline: linked issues and Projects, Gherkin feature files, requirement trace
- `CTR-E15-F01-T04` [01 SpecTrace] Enhanced evidence from customer CI: test-runner results for business invariants
- `CTR-E15-F01-T05` [01 SpecTrace] Interview rubric for the Tech Writer
- `CTR-E15-F01-T06` [01 SpecTrace] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F02-T01` [02 ArchGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F02-T02` [02 ArchGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F02-T03` [02 ArchGuard] Tier 0 baseline: dependency-cruiser/Madge, go list, cargo metadata, tree-sitter import graph, Mermaid
- `CTR-E15-F02-T04` [02 ArchGuard] Enhanced evidence from customer CI: ArchUnit on compiled Java
- `CTR-E15-F02-T05` [02 ArchGuard] Interview rubric for the Tech Writer
- `CTR-E15-F02-T06` [02 ArchGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F03-T01` [03 CleanCode] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F03-T02` [03 CleanCode] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F03-T03` [03 CleanCode] Tier 0 baseline: Ruff, ESLint (platform config on forks), Radon, jscpd
- `CTR-E15-F03-T04` [03 CleanCode] Enhanced evidence from customer CI: Clippy, full golangci-lint, SonarQube/SonarCloud import
- `CTR-E15-F03-T05` [03 CleanCode] Interview rubric for the Tech Writer
- `CTR-E15-F03-T06` [03 CleanCode] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F04-T01` [04 VisualGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F04-T02` [04 VisualGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F04-T03` [04 VisualGuard] Tier 0 baseline: Stylelint, design-token checks
- `CTR-E15-F04-T04` [04 VisualGuard] Enhanced evidence from customer CI: Storybook with Playwright screenshots, pixelmatch or Chromatic
- `CTR-E15-F04-T05` [04 VisualGuard] Interview rubric for the Tech Writer
- `CTR-E15-F04-T06` [04 VisualGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F05-T01` [05 JourneyWise] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F05-T02` [05 JourneyWise] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F05-T03` [05 JourneyWise] Tier 0 baseline: flow and UI-state review, analytics event schemas
- `CTR-E15-F05-T04` [05 JourneyWise] Enhanced evidence from customer CI: Playwright journeys, screenshots and traces
- `CTR-E15-F05-T05` [05 JourneyWise] Interview rubric for the Tech Writer
- `CTR-E15-F05-T06` [05 JourneyWise] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F06-T01` [06 AccessFirst] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F06-T02` [06 AccessFirst] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F06-T03` [06 AccessFirst] Tier 0 baseline: static semantics and ARIA lint, WCAG rule mapping
- `CTR-E15-F06-T04` [06 AccessFirst] Enhanced evidence from customer CI: axe-core, Pa11y, Playwright keyboard and focus tests
- `CTR-E15-F06-T05` [06 AccessFirst] Interview rubric for the Tech Writer
- `CTR-E15-F06-T06` [06 AccessFirst] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F07-T01` [07 FrontendForge] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F07-T02` [07 FrontendForge] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F07-T03` [07 FrontendForge] Tier 0 baseline: ESLint framework plugins
- `CTR-E15-F07-T04` [07 FrontendForge] Enhanced evidence from customer CI: tsc, Vitest/Jest with Testing Library, framework builds
- `CTR-E15-F07-T05` [07 FrontendForge] Interview rubric for the Tech Writer
- `CTR-E15-F07-T06` [07 FrontendForge] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F08-T01` [08 APIShield] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F08-T02` [08 APIShield] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F08-T03` [08 APIShield] Tier 0 baseline: Spectral, OpenAPI diff
- `CTR-E15-F08-T04` [08 APIShield] Enhanced evidence from customer CI: Schemathesis, Pact, Newman
- `CTR-E15-F08-T05` [08 APIShield] Interview rubric for the Tech Writer
- `CTR-E15-F08-T06` [08 APIShield] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F09-T01` [09 DataGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F09-T02` [09 DataGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F09-T03` [09 DataGuard] Tier 0 baseline: SQLFluff, migration diff analysis
- `CTR-E15-F09-T04` [09 DataGuard] Enhanced evidence from customer CI: migrations on temporary databases, EXPLAIN, pgTAP
- `CTR-E15-F09-T05` [09 DataGuard] Interview rubric for the Tech Writer
- `CTR-E15-F09-T06` [09 DataGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F10-T01` [11 TrustKeeper] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F10-T02` [11 TrustKeeper] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F10-T03` [11 TrustKeeper] Tier 0 baseline: OPA/Rego policy evaluation, ASVS mapping, Presidio on text outputs
- `CTR-E15-F10-T04` [11 TrustKeeper] Enhanced evidence from customer CI: OAuth/OIDC harnesses, authenticated cross-tenant API tests
- `CTR-E15-F10-T05` [11 TrustKeeper] Interview rubric for the Tech Writer
- `CTR-E15-F10-T06` [11 TrustKeeper] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F11-T01` [12 PerfLens] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F11-T02` [12 PerfLens] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F11-T03` [12 PerfLens] Tier 0 baseline: complexity and data-access-pattern review
- `CTR-E15-F11-T04` [12 PerfLens] Enhanced evidence from customer CI: k6, Lighthouse CI, hyperfine/Criterion.rs/JMH, profilers
- `CTR-E15-F11-T05` [12 PerfLens] Interview rubric for the Tech Writer
- `CTR-E15-F11-T06` [12 PerfLens] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F12-T01` [13 ScaleArchitect] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F12-T02` [13 ScaleArchitect] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F12-T03` [13 ScaleArchitect] Tier 0 baseline: HPA manifest validation, queue and cache configuration review
- `CTR-E15-F12-T04` [13 ScaleArchitect] Enhanced evidence from customer CI: k6 stress tests, Toxiproxy, broker diagnostics
- `CTR-E15-F12-T05` [13 ScaleArchitect] Interview rubric for the Tech Writer
- `CTR-E15-F12-T06` [13 ScaleArchitect] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F13-T01` [14 ResilienceGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F13-T02` [14 ResilienceGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F13-T03` [14 ResilienceGuard] Tier 0 baseline: retry-policy and error-taxonomy validator
- `CTR-E15-F13-T04` [14 ResilienceGuard] Enhanced evidence from customer CI: Toxiproxy, Chaos Mesh/Litmus, fault-hook tests
- `CTR-E15-F13-T05` [14 ResilienceGuard] Interview rubric for the Tech Writer
- `CTR-E15-F13-T06` [14 ResilienceGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F14-T01` [15 RaceWatch] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F14-T02` [15 RaceWatch] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F14-T03` [15 RaceWatch] Tier 0 baseline: shared-state and locking review
- `CTR-E15-F14-T04` [15 RaceWatch] Enhanced evidence from customer CI: Go race detector, ThreadSanitizer, Loom, jcstress
- `CTR-E15-F14-T05` [15 RaceWatch] Interview rubric for the Tech Writer
- `CTR-E15-F14-T06` [15 RaceWatch] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F15-T01` [17 PlatformScout] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F15-T02` [17 PlatformScout] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F15-T03` [17 PlatformScout] Tier 0 baseline: Browserslist/caniuse-lite feature checks
- `CTR-E15-F15-T04` [17 PlatformScout] Enhanced evidence from customer CI: Playwright browser projects, Actions matrix builds, emulators, BrowserStack/Sauce Labs
- `CTR-E15-F15-T05` [17 PlatformScout] Interview rubric for the Tech Writer
- `CTR-E15-F15-T06` [17 PlatformScout] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F16-T01` [19 InfraSentry] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F16-T02` [19 InfraSentry] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F16-T03` [19 InfraSentry] Tier 0 baseline: TFLint, Checkov/Trivy config scans, kubeconform, Helm lint/template, Conftest
- `CTR-E15-F16-T04` [19 InfraSentry] Enhanced evidence from customer CI: Terraform/OpenTofu validate and plan (needs provider plugins)
- `CTR-E15-F16-T05` [19 InfraSentry] Interview rubric for the Tech Writer
- `CTR-E15-F16-T06` [19 InfraSentry] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F17-T01` [20 SignalWatch] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F17-T02` [20 SignalWatch] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F17-T03` [20 SignalWatch] Tier 0 baseline: promtool, structured-log schema validation
- `CTR-E15-F17-T04` [20 SignalWatch] Enhanced evidence from customer CI: telemetry integration tests, Grafana/Prometheus comparisons
- `CTR-E15-F17-T05` [20 SignalWatch] Interview rubric for the Tech Writer
- `CTR-E15-F17-T06` [20 SignalWatch] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F18-T01` [22 DataSteward] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F18-T02` [22 DataSteward] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F18-T03` [22 DataSteward] Tier 0 baseline: data-classification rules, retention and deletion path review, dbt project parsing
- `CTR-E15-F18-T04` [22 DataSteward] Enhanced evidence from customer CI: Great Expectations/Pandera, dbt tests, retention harnesses
- `CTR-E15-F18-T05` [22 DataSteward] Interview rubric for the Tech Writer
- `CTR-E15-F18-T06` [22 DataSteward] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F19-T01` [23 DocSmith] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F19-T02` [23 DocSmith] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F19-T03` [23 DocSmith] Tier 0 baseline: Vale, markdownlint, internal link checks
- `CTR-E15-F19-T04` [23 DocSmith] Enhanced evidence from customer CI: external link checks, TypeDoc/Sphinx builds, example tests
- `CTR-E15-F19-T05` [23 DocSmith] Interview rubric for the Tech Writer
- `CTR-E15-F19-T06` [23 DocSmith] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F20-T01` [24 LocaleGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F20-T02` [24 LocaleGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F20-T03` [24 LocaleGuard] Tier 0 baseline: FormatJS/i18next validation, ICU MessageFormat, CLDR data, hardcoded-string detection
- `CTR-E15-F20-T04` [24 LocaleGuard] Enhanced evidence from customer CI: Playwright pseudo-localization and RTL tests
- `CTR-E15-F20-T05` [24 LocaleGuard] Interview rubric for the Tech Writer
- `CTR-E15-F20-T06` [24 LocaleGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F21-T01` [25 PolicyAudit] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F21-T02` [25 PolicyAudit] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F21-T03` [25 PolicyAudit] Tier 0 baseline: ScanCode, REUSE, SPDX normalization, OPA control mappings
- `CTR-E15-F21-T04` [25 PolicyAudit] Enhanced evidence from customer CI: SBOM and license reports from CI
- `CTR-E15-F21-T05` [25 PolicyAudit] Interview rubric for the Tech Writer
- `CTR-E15-F21-T06` [25 PolicyAudit] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F22-T01` [26 ModelGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F22-T02` [26 ModelGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F22-T03` [26 ModelGuard] Tier 0 baseline: prompt and template diff review, output-schema checks, token-cost estimate
- `CTR-E15-F22-T04` [26 ModelGuard] Enhanced evidence from customer CI: promptfoo, DeepEval, garak with customer keys
- `CTR-E15-F22-T05` [26 ModelGuard] Interview rubric for the Tech Writer
- `CTR-E15-F22-T06` [26 ModelGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F23-T01` [27 CostWise] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F23-T02` [27 CostWise] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F23-T03` [27 CostWise] Tier 0 baseline: Infracost (pricing API via the platform proxy), model token-cost estimator
- `CTR-E15-F23-T04` [27 CostWise] Enhanced evidence from customer CI: OpenCost, read-only cloud billing APIs, resource profilers
- `CTR-E15-F23-T05` [27 CostWise] Interview rubric for the Tech Writer
- `CTR-E15-F23-T06` [27 CostWise] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F24-T01` [28 ReleaseGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F24-T02` [28 ReleaseGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F24-T03` [28 ReleaseGuard] Tier 0 baseline: oasdiff, buf breaking, Changesets/semantic-release checks, export-surface diff
- `CTR-E15-F24-T04` [28 ReleaseGuard] Enhanced evidence from customer CI: cargo-semver-checks, migration and compatibility tests
- `CTR-E15-F24-T05` [28 ReleaseGuard] Interview rubric for the Tech Writer
- `CTR-E15-F24-T06` [28 ReleaseGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F25-T01` [29 RecoveryGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F25-T02` [29 RecoveryGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F25-T03` [29 RecoveryGuard] Tier 0 baseline: backup and DR configuration review (restic, Borg, pgBackRest, Velero)
- `CTR-E15-F25-T04` [29 RecoveryGuard] Enhanced evidence from customer CI: restore drills in isolated environments, RPO/RTO measurements
- `CTR-E15-F25-T05` [29 RecoveryGuard] Interview rubric for the Tech Writer
- `CTR-E15-F25-T06` [29 RecoveryGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F26-T01` Registry conformance test enforcing exactly 30 agents
- `CTR-E15-F26-T02` Conformance gate in CI for manifest changes
- `CTR-E15-F28-T01` [10 ThreatSentinel] Enhanced evidence from customer CI: CodeQL (or its code-scanning alerts), OWASP ZAP
- `CTR-E15-F28-T02` [10 ThreatSentinel] Interview rubric for the Tech Writer
- `CTR-E15-F28-T03` [21 SupplyShield] Enhanced evidence from customer CI: Cosign verification and image scans of built artifacts
- `CTR-E15-F28-T04` [21 SupplyShield] Interview rubric for the Tech Writer
- `CTR-E15-F28-T05` [18 PipelineGuard] Enhanced evidence from customer CI: deployment smoke tests in disposable environments
- `CTR-E15-F28-T06` [18 PipelineGuard] Interview rubric for the Tech Writer
- `CTR-E15-F28-T07` [16 TestPilot] Enhanced evidence from customer CI: test runs, coverage, Hypothesis/fast-check, Stryker
- `CTR-E15-F28-T08` [16 TestPilot] Interview rubric for the Tech Writer
- `CTR-E15-F28-T09` [30 ShipReady] Enhanced evidence: artifact provenance and deployment health APIs
- `CTR-E15-F28-T10` [30 ShipReady] Interview rubric for the Tech Writer

## CTR-REQ-003: The router selects relevant agents and cannot omit organization-mandatory review disciplines.

- `CTR-E07-F04-T01` Classify changed areas per the §7 routing rows
- `CTR-E07-F04-T02` Risk score from paths, size and sensitivity
- `CTR-E07-F04-T03` Large-PR policy: summary-only above max_changed_lines_auto unless triggered
- `CTR-E07-F04-T04` Exclude generated and vendored files; route lockfiles to SupplyShield
- `CTR-E07-F05-T01` Routing table v1 as data, with floor evaluation
- `CTR-E07-F05-T02` Model router (router tier) may add agents or raise depth, never remove
- `CTR-E07-F05-T03` Routing decision record: agents, risk, tiers, fusion groups, justification
- `CTR-E07-F05-T04` Property test: the router never removes a floor or mandatory agent
- `CTR-E07-F06-T01` Skip drafts until ready_for_review; cancel on converted_to_draft
- `CTR-E07-F06-T02` Bot PRs (Dependabot, Renovate) route to SupplyShield and ReleaseGuard only
- `CTR-E17-F03-T01` mandatory_when evaluation: paths, labels and minimum risk
- `CTR-E17-F03-T02` Docs-only changes skip security review unless policy requires it

## CTR-REQ-004: Agents support model-specific sequential and parallel turns, fresh and continued context, and bounded incremental reruns.

- `CTR-E07-F07-T01` Incremental re-review: overlapping agents plus re-verification of open findings
- `CTR-E07-F07-T02` Preserve history and mark stale-SHA results
- `CTR-E13-F02-T01` Migrations: WorkflowTemplate, WorkflowVersion, WorkflowStage
- `CTR-E13-F02-T02` Workflow YAML/JSON schema for the §14 node types
- `CTR-E13-F02-T03` Generic DAG interpreter workflow with per-run version pinning
- `CTR-E13-F02-T04` Node implementations: trigger, routing, shared scanner, specialist agent, model turn, context transform, parallel branch
- `CTR-E13-F02-T05` Gate nodes: consensus, arbitrator, budget, human; publisher, re-review and finish
- `CTR-E13-F02-T06` Migrate the M1 runner onto the interpreter
- `CTR-E13-F03-T01` Fresh, continued and findings-only context builders
- `CTR-E13-F03-T02` Parallel independent, sequential handoff and adversarial patterns
- `CTR-E13-F03-T03` Immutable context snapshots with content hash and lineage

## CTR-REQ-005: Admins can add approved endpoints, assign models to agents, set budgets and delegate only permitted model choices.

- `CTR-E03-F06-T01` Role model for the §1 roles plus Plan approver
- `CTR-E03-F06-T02` Authorization middleware: deny-by-default, audited decisions
- `CTR-E03-F06-T03` Command authorization against the actor's live repository permission
- `CTR-E03-F06-T04` RBAC test matrix for every sensitive action
- `CTR-E06-F06-T01` Migrations: ProviderConnection, ModelRegistryEntry, ModelCapabilityProfile, AllowedModelPool, TierMapping
- `CTR-E06-F06-T02` Registry records per §9: identity, capabilities, constraints, health, prompt compatibility
- `CTR-E06-F06-T03` Health checks, effective priority and fallback lists
- `CTR-E06-F06-T04` GET /model-registry filtered by caller authorization
- `CTR-E17-F04-T01` Modes: locked, preset choice, model choice, agent customization, workflow builder, advanced
- `CTR-E17-F04-T02` Delegation tests per mode
- `CTR-E18-F03-T01` Repository policy view: agents, models, presets, risk levels, budgets, thresholds, config source
- `CTR-E18-F03-T02` Policy change preview
- `CTR-E18-F10-T01` Model registry and tier-mapping administration
- `CTR-E18-F10-T02` Provider connection management and connection test

## CTR-REQ-006: Model aliases are validated; a model that is not available to a tenant is unavailable in the workflow builder or clearly blocked.

- `CTR-E01-F08-T03` M2 exit gate: two real providers plus mock pass conformance tests; independence rule enforced
- `CTR-E06-F10-T01` Tier mappings per organization, repository and agent
- `CTR-E06-F10-T02` Independence validation: verifier vendor differs from deep; same-model aliases are not independent
- `CTR-E06-F10-T03` Fail validation when an alias or capability cannot be resolved
- `CTR-E13-F07-T01` POST /workflow-versions/validate
- `CTR-E13-F07-T02` Configuration versions are immutable once a run starts
- `CTR-E18-F09-T01` YAML/JSON editor with policy linter and preview
- `CTR-E18-F09-T02` Unavailable models are blocked in the editor
- `CTR-E18-F15-T01` Drag-and-drop workflow builder on top of the validated editor
- `CTR-E18-F15-T02` Builder usability test

## CTR-REQ-007: Optional customer API-key, provider-sanctioned runtime and self-hosted connections never become prerequisites for paid managed reviews.

- `CTR-E06-F11-T01` POST /provider-connections/test with sanitized results
- `CTR-E06-F11-T02` BYOK keys as vault references, tenant-checked, never mounted into sandboxes

## CTR-REQ-008: GitHub publishing generates valid diff-line suggestions and consolidated reviews with a truthful completion status.

- `CTR-E01-F08-T02` M1 exit gate: accurate inline suggestions on the platform's own PRs; baseline precision and cost per PR recorded
- `CTR-E10-F01-T01` Consolidated review composer: summary plus inline comments
- `CTR-E10-F01-T02` COMMENT by default; review event from organization policy
- `CTR-E10-F03-T01` Diff-position computation for review comments
- `CTR-E10-F03-T02` Suggestion rules: new side, one hunk, applies cleanly, syntax-checked
- `CTR-E10-F03-T03` Off-diff findings go to the summary or check, never to an unrelated line

## CTR-REQ-009: Model votes, agent decisions and native GitHub review events are represented distinctly.

- `CTR-E07-F02-T01` Run state machine with execution status separate from decision (§6)
- `CTR-E07-F02-T02` Build the shared PR context once per run
- `CTR-E07-F02-T03` Inconclusive on failure: no pass without completed mandatory agents
- `CTR-E07-F02-T04` Agent runner for the M1 vertical slice (pre-Temporal)
- `CTR-E09-F04-T01` Workflow state from agent decisions
- `CTR-E09-F04-T02` Map workflow state to check conclusion and review event, including fail-open and fail-closed
- `CTR-E09-F05-T01` Finding lifecycle state machine
- `CTR-E09-F05-T02` Deduplicate across models while keeping disagreements
- `CTR-E10-F02-T01` Aggregate check-run lifecycle
- `CTR-E10-F02-T02` Per-agent checks only for agents that ran (off by default)
- `CTR-E10-F02-T03` Stable check-name test
- `CTR-E18-F06-T01` Side-by-side independent findings, overlaps, disagreement reasons and verifier evidence
- `CTR-E18-F06-T02` Model comparison export

## CTR-REQ-010: Every agent has a status card; each model step shows context mode, findings, vote, latency and cost.

- `CTR-E18-F04-T01` PR review view: workflow graph (React Flow), status and head SHA
- `CTR-E18-F04-T02` Blocking findings, estimated versus actual cost, and the review-unit quote
- `CTR-E18-F05-T01` Agent cards for all states: pending, queued, running, verifying, awaiting developer, completed, skipped, failed, blocked
- `CTR-E18-F05-T02` Per-stage timeline: context mode, findings, vote, latency and cost
- `CTR-E18-F05-T03` Rerun controls with authorization

## CTR-REQ-011: Billing can be fully disabled while end-to-end tests run with mock inference and seeded entitlements.

- `CTR-E01-F08-T01` M0 exit gate: mocked review end to end on a sandbox repository, traced to the head SHA
- `CTR-E06-F01-T01` Provider adapter interface: invoke, stream, structured output, usage
- `CTR-E06-F01-T02` Mock provider with deterministic fixtures keyed by prompt hash
- `CTR-E07-F01-T01` PR snapshot service: diff, files and head SHA into CommitSnapshot
- `CTR-E07-F01-T02` Mock review run: one mock agent through the mock gateway
- `CTR-E07-F01-T03` Publisher dry-run: rendered review and check payload stored, traceable to the head SHA
- `CTR-E07-F01-T04` End-to-end test on the sandbox repository
- `CTR-E20-F01-T01` BILLING_MODE=disabled with a test banner
- `CTR-E20-F01-T02` Seeded entitlements and fixtures: paid, free, trial, pending-change, cancelled

## CTR-REQ-012: A paid customer can use platform-managed inference without supplying an AI subscription or model API key.

- `CTR-E03-F05-T01` GitHub user-to-server OAuth login for the dashboard
- `CTR-E03-F05-T02` Permission snapshot: which installations and repositories a user can access
- `CTR-E03-F05-T03` Session security: rotation, revocation and CSRF protection
- `CTR-E03-F05-T04` github_app_authorization revoked invalidates user-to-server tokens
- `CTR-E06-F03-T01` Anthropic adapter through a Claude Console API key
- `CTR-E06-F03-T02` First provider passes conformance and is recorded in the registry
- `CTR-E06-F03-T03` Fixture recorder: record live responses for deterministic replay

## CTR-REQ-013: GitHub Marketplace purchase, change, cancellation, trial and reconciliation work once the listing is eligible.

- `CTR-E01-F08-T08` M7 exit gate: listing approved; purchase flow verified with stubbed endpoints and live events
- `CTR-E22-F01-T01` Verified domain and 2FA for CompleteTech-Review; apply for publisher verification
- `CTR-E22-F01-T02` Production apps registered under the confirmed name
- `CTR-E22-F02-T01` Track installations toward 100+
- `CTR-E22-F02-T02` Private beta onboarding plan
- `CTR-E22-F03-T01` Listing content: description, screenshots, pricing, support and privacy links
- `CTR-E22-F03-T02` Claims review against measured quality
- `CTR-E22-F04-T01` Paid plans with monthly and annual prices (at most 10 plans)
- `CTR-E22-F04-T02` Migrate paid plans from Stripe to Marketplace without dual billing
- `CTR-E22-F05-T01` Handlers for purchased, changed, cancelled, pending_change and pending_change_cancelled
- `CTR-E22-F05-T02` Tests against GitHub's stubbed Marketplace endpoints and recorded payloads
- `CTR-E22-F05-T03` Reconcile against Marketplace API state
- `CTR-E22-F06-T01` Free trial (14 days): countdown and conversion warning
- `CTR-E22-F06-T02` Cancelled trial: disable paid features; delete private data within 30 days
- `CTR-E22-F09-T01` Billing state: Payment method missing (Marketplace)
- `CTR-E22-F09-T02` Billing state: Scheduled downgrade (pending_change)
- `CTR-E22-F09-T03` Billing state: Cancelled Marketplace trial

## CTR-REQ-014: External hosted checkout (when configured) supports payment methods without storing raw card details.

- `CTR-E01-F08-T06` M5 exit gate: no double charge; cancel, upgrade, refund and retry tests pass
- `CTR-E20-F02-T01` Stripe hosted checkout for plans
- `CTR-E20-F02-T02` Stripe customer billing portal for payment methods and invoices
- `CTR-E20-F02-T03` Store processor references only; never raw card data
- `CTR-E20-F03-T01` Migrations: PaymentProviderEvent and ReconciliationRecord
- `CTR-E20-F03-T02` Verified Stripe webhooks with idempotent persistence and reconciliation
- `CTR-E20-F03-T03` Access changes only from verified events, never from a redirect
- `CTR-E20-F03-T04` Link the GitHub installation to the payer
- `CTR-E20-F08-T01` Public install page and setup-URL flow
- `CTR-E20-F08-T02` Plan selection to checkout to installation link

## CTR-REQ-015: Usage and review units reconcile idempotently across retries, refunds, plan changes and partial model failures.

- `CTR-E01-F08-T06` M5 exit gate: no double charge; cancel, upgrade, refund and retry tests pass
- `CTR-E04-F05-T01` Idempotency-key convention and shared library
- `CTR-E04-F05-T02` Idempotency audit of every write path
- `CTR-E05-F05-T01` Migrations: UsageEvent, CostReservation, ReviewUnitQuote, CreditLedgerEntry
- `CTR-E05-F05-T02` Migrations: BillingAccount, BillingChannel, Subscription, Plan, Entitlement (effective-dated)
- `CTR-E06-F04-T01` Shared PR context as a cacheable prompt prefix
- `CTR-E06-F04-T02` Token and cost accounting per invocation
- `CTR-E14-F01-T01` Ledger skeleton: append-only entries and posting API
- `CTR-E14-F01-T02` Ledger inspection tooling for development
- `CTR-E14-F03-T01` Reserve units and the monetary budget at admission
- `CTR-E14-F03-T02` Settle actual usage and release unused reserves
- `CTR-E14-F04-T01` Double-entry postings with idempotency keys and a reconciliation job
- `CTR-E14-F04-T02` Replay test: duplicate and out-of-order events yield one review and one debit
- `CTR-E20-F03-T01` Migrations: PaymentProviderEvent and ReconciliationRecord
- `CTR-E20-F03-T02` Verified Stripe webhooks with idempotent persistence and reconciliation
- `CTR-E20-F03-T03` Access changes only from verified events, never from a redirect
- `CTR-E20-F03-T04` Link the GitHub installation to the payer
- `CTR-E20-F06-T01` Billing state: No payment mode
- `CTR-E20-F06-T02` Billing state: Processor payment missing
- `CTR-E20-F06-T03` Billing state: Pending purchase
- `CTR-E20-F06-T04` Billing state: Trial
- `CTR-E20-F06-T05` Billing state: Payment failure
- `CTR-E20-F06-T06` Billing state: Downgrade or cancellation
- `CTR-E20-F06-T07` Billing state: Subscription ambiguity
- `CTR-E20-F06-T08` Billing state: Uninstall or org transfer
- `CTR-E20-F06-T09` Billing state: Provider spend exhaustion
- `CTR-E20-F06-T10` Billing state: Usage ledger mismatch
- `CTR-E20-F07-T01` No double charge across retries and webhook replays
- `CTR-E20-F07-T02` Cancel, upgrade, refund and retry scenario tests

## CTR-REQ-016: Budgets and quotas are enforced at admission and at runtime; exhaustion never produces an inaccurate approval.

- `CTR-E06-F04-T01` Shared PR context as a cacheable prompt prefix
- `CTR-E06-F04-T02` Token and cost accounting per invocation
- `CTR-E07-F02-T03` Inconclusive on failure: no pass without completed mandatory agents
- `CTR-E08-F04-T01` Cache tool results by tool version, config hash and blob hash
- `CTR-E08-F04-T02` Cache metrics and eviction policy
- `CTR-E13-F05-T01` Budget gate: stop optional turns at the cap and keep completed findings
- `CTR-E13-F05-T02` Human gate with signals and timeouts
- `CTR-E13-F05-T03` Bounded remediation loops (max_verification_cycles)
- `CTR-E14-F03-T01` Reserve units and the monetary budget at admission
- `CTR-E14-F03-T02` Settle actual usage and release unused reserves
- `CTR-E14-F05-T01` Caps: organization daily and monthly, per-run max cost, stop-before-overspend
- `CTR-E14-F05-T02` Cap configuration and audit
- `CTR-E14-F06-T01` Committed, reserved and actual spend metrics with anomaly alerts
- `CTR-E14-F06-T02` Cost-per-PR reporting by preset
- `CTR-E20-F04-T01` Effective-dated entitlements and the plan catalog
- `CTR-E20-F04-T02` Entitlement gates at admission
- `CTR-E20-F06-T01` Billing state: No payment mode
- `CTR-E20-F06-T02` Billing state: Processor payment missing
- `CTR-E20-F06-T03` Billing state: Pending purchase
- `CTR-E20-F06-T04` Billing state: Trial
- `CTR-E20-F06-T05` Billing state: Payment failure
- `CTR-E20-F06-T06` Billing state: Downgrade or cancellation
- `CTR-E20-F06-T07` Billing state: Subscription ambiguity
- `CTR-E20-F06-T08` Billing state: Uninstall or org transfer
- `CTR-E20-F06-T09` Billing state: Provider spend exhaustion
- `CTR-E20-F06-T10` Billing state: Usage ledger mismatch

## CTR-REQ-017: Provider failure, lost webhooks, stale commits and agent failures are observable and recoverable.

- `CTR-E04-F03-T01` List recent deliveries per app and detect failures
- `CTR-E04-F03-T02` Redeliver failed deliveries with backoff; alert on repeated failures
- `CTR-E04-F03-T03` Schedule the reconciler and export metrics
- `CTR-E04-F04-T01` Open-PR sweep: find PRs without a run for their head SHA and enqueue them
- `CTR-E04-F04-T02` Sweep metrics and alerting
- `CTR-E04-F05-T01` Idempotency-key convention and shared library
- `CTR-E04-F05-T02` Idempotency audit of every write path
- `CTR-E07-F07-T01` Incremental re-review: overlapping agents plus re-verification of open findings
- `CTR-E07-F07-T02` Preserve history and mark stale-SHA results
- `CTR-E07-F10-T01` Debounce synchronize bursts (90-second quiet period)
- `CTR-E07-F10-T02` Supersede: cancel stale-SHA runs and model calls, release reservations
- `CTR-E10-F06-T01` Per-installation write queue with a token bucket
- `CTR-E10-F06-T02` Annotation batching (50 per request) and 65,535-character limits
- `CTR-E10-F06-T03` Retries honor Retry-After without duplicate reviews
- `CTR-E13-F06-T01` Pre-reservation checks: authorization, capability, region, budget and health
- `CTR-E13-F06-T02` Approved fallback lists with independence revalidation
- `CTR-E13-F06-T03` Failure modes: fail_closed, fail_open and fail_closed_for_mandatory
- `CTR-E13-F06-T04` Bounded retries, circuit breakers, rate-limit backoff and checkpoints
- `CTR-E14-F04-T02` Replay test: duplicate and out-of-order events yield one review and one debit
- `CTR-E21-F05-T01` Load and scale tests at target concurrency
- `CTR-E21-F05-T02` Chaos tests: provider outage, webhook loss, queue failure, Temporal worker loss
- `CTR-E21-F06-T01` SLOs: time to first review (p50 and p95), availability and webhook acknowledgement
- `CTR-E21-F06-T02` Alerting and on-call runbooks
- `CTR-E21-F10-T01` Incident tooling: token revocation, model-connection disable, spend stop
- `CTR-E21-F10-T02` Incident drill
- `CTR-E21-F11-T01` OpenTelemetry traces, metrics and logs with GenAI semantic conventions
- `CTR-E21-F11-T02` Queue, agent-failure and false-positive telemetry dashboards
- `CTR-E21-F11-T03` Exclude prompt and response bodies from third-party observability by default
- `CTR-E21-F12-T01` Per-tenant fairness, global and endpoint concurrency, and job priority
- `CTR-E21-F12-T02` Fairness load test

## CTR-REQ-018: Security and access controls prevent cross-tenant leaks, prompt-injection privilege escalation and unsafe execution of untrusted code.

- `CTR-E01-F08-T07` M6 exit gate: SLO and security acceptance gates met
- `CTR-E03-F03-T01` App JWT and installation-token minting with a per-installation cache
- `CTR-E03-F03-T02` Private-key and webhook-secret rotation runbook with dual-key support
- `CTR-E05-F01-T01` Migrations: Tenant, Organization, Repository, Installation, Member, Role
- `CTR-E05-F01-T02` Migrations: PolicyVersion and RepositoryConfigSnapshot
- `CTR-E05-F07-T01` Enable row-level security policies on every tenant table
- `CTR-E05-F07-T02` CI check: fail when a table lacks tenant_id or an RLS policy
- `CTR-E05-F07-T03` Cross-tenant access tests at the data layer
- `CTR-E05-F09-T01` Per-tenant data keys with envelope encryption
- `CTR-E05-F09-T02` Object storage for evidence and snapshots, encrypted per tenant
- `CTR-E08-F01-T01` Sandbox runner with microVM or gVisor isolation and read-only snapshots
- `CTR-E08-F01-T02` Hard CPU, memory, filesystem and time limits
- `CTR-E08-F01-T03` Isolation test suite: no secrets, no host access, egress only through the proxy
- `CTR-E21-F02-T01` Threat model (STRIDE) for both apps, sandbox, gateway, planner and billing
- `CTR-E21-F02-T02` External penetration test and remediation
- `CTR-E21-F03-T01` Tenancy suite: SQL, storage, caches, logs, queues and identity claims
- `CTR-E21-F03-T02` BYOK tenant-match and no-sandbox-mount tests
- `CTR-E21-F04-T01` Prompt-injection corpus and defenses: repository text as data; AI-addressed text becomes a finding
- `CTR-E21-F04-T02` Read-only retrieval tools scoped to the snapshot; no network, credentials or publishing
- `CTR-E21-F04-T03` Output validation and sanitization regression suite

## CTR-REQ-019: A phased production rollout includes load, security, recovery, billing, provider-terms and review-quality tests.

- `CTR-E01-F08-T01` M0 exit gate: mocked review end to end on a sandbox repository, traced to the head SHA
- `CTR-E01-F08-T02` M1 exit gate: accurate inline suggestions on the platform's own PRs; baseline precision and cost per PR recorded
- `CTR-E01-F08-T03` M2 exit gate: two real providers plus mock pass conformance tests; independence rule enforced
- `CTR-E01-F08-T04` M3 exit gate: all 30 agents pass manifest conformance and a per-agent evaluation floor
- `CTR-E01-F08-T05` M4 exit gate: organization policy cannot be bypassed; Tech Writer writes only after approval and reads back
- `CTR-E01-F08-T06` M5 exit gate: no double charge; cancel, upgrade, refund and retry tests pass
- `CTR-E01-F08-T07` M6 exit gate: SLO and security acceptance gates met
- `CTR-E01-F08-T08` M7 exit gate: listing approved; purchase flow verified with stubbed endpoints and live events
- `CTR-E21-F01-T01` Provision production from the same IaC modules
- `CTR-E21-F01-T02` Production access controls and break-glass procedure
- `CTR-E21-F02-T01` Threat model (STRIDE) for both apps, sandbox, gateway, planner and billing
- `CTR-E21-F02-T02` External penetration test and remediation
- `CTR-E21-F05-T01` Load and scale tests at target concurrency
- `CTR-E21-F05-T02` Chaos tests: provider outage, webhook loss, queue failure, Temporal worker loss
- `CTR-E21-F06-T01` SLOs: time to first review (p50 and p95), availability and webhook acknowledgement
- `CTR-E21-F06-T02` Alerting and on-call runbooks
- `CTR-E21-F07-T01` Database backup and restore drill
- `CTR-E21-F07-T02` Secrets recovery and DR runbook drill

## CTR-REQ-020: Webhooks are acknowledged within 10 seconds; failed deliveries are redelivered by the reconciler; duplicates are idempotent by delivery ID.

- `CTR-E01-F08-T01` M0 exit gate: mocked review end to end on a sandbox repository, traced to the head SHA
- `CTR-E04-F01-T01` Ingress service with per-app routes /github/webhooks/{app}
- `CTR-E04-F01-T02` HMAC SHA-256 signature verification with dual-secret rotation
- `CTR-E04-F01-T03` Persist, enqueue, then acknowledge: p99 under 10 seconds
- `CTR-E04-F01-T04` Durable queue with at-least-once delivery and a dead-letter queue
- `CTR-E04-F02-T01` Deduplicate by X-GitHub-Delivery with idempotency keys (installation + head SHA or session)
- `CTR-E04-F02-T02` Redelivery test: the same delivery is processed once
- `CTR-E04-F03-T01` List recent deliveries per app and detect failures
- `CTR-E04-F03-T02` Redeliver failed deliveries with backoff; alert on repeated failures
- `CTR-E04-F03-T03` Schedule the reconciler and export metrics

## CTR-REQ-021: All five marketplace_purchase actions are handled with effective-dated entitlements; Marketplace tests run against stubbed endpoints.

- `CTR-E01-F08-T08` M7 exit gate: listing approved; purchase flow verified with stubbed endpoints and live events
- `CTR-E05-F10-T03` Delete private data within 30 days of a cancelled Marketplace trial
- `CTR-E22-F05-T01` Handlers for purchased, changed, cancelled, pending_change and pending_change_cancelled
- `CTR-E22-F05-T02` Tests against GitHub's stubbed Marketplace endpoints and recorded payloads
- `CTR-E22-F05-T03` Reconcile against Marketplace API state
- `CTR-E22-F06-T01` Free trial (14 days): countdown and conversion warning
- `CTR-E22-F06-T02` Cancelled trial: disable paid features; delete private data within 30 days
- `CTR-E22-F09-T01` Billing state: Payment method missing (Marketplace)
- `CTR-E22-F09-T02` Billing state: Scheduled downgrade (pending_change)
- `CTR-E22-F09-T03` Billing state: Cancelled Marketplace trial

## CTR-REQ-022: Repositories that use merge queues receive the aggregate check on merge-group commits.

- `CTR-E07-F08-T01` Report the aggregate check on merge_group.checks_requested from the PR result
- `CTR-E07-F08-T02` Re-review only when the merge group changes code the review depended on
- `CTR-E10-F02-T01` Aggregate check-run lifecycle
- `CTR-E10-F02-T02` Per-agent checks only for agents that ran (off by default)
- `CTR-E10-F02-T03` Stable check-name test

## CTR-REQ-023: Repository configuration is read from the base branch; a pull request cannot change its own review policy.

- `CTR-E01-F08-T05` M4 exit gate: organization policy cannot be bypassed; Tech Writer writes only after approval and reads back
- `CTR-E07-F03-T01` Load organization policy and repository config from the base branch
- `CTR-E07-F03-T02` Test: a pull request that edits the config cannot change its own review
- `CTR-E17-F01-T01` Policy resolution: platform floor, org, repo, workflow, agent, request
- `CTR-E17-F01-T02` Tighten-only merge with tests
- `CTR-E17-F02-T01` .github/multi-agent-review.yml schema (zod and JSON Schema)
- `CTR-E17-F02-T02` Base-branch read and PR-head config ignored, with tests
- `CTR-E17-F02-T03` Custom instructions treated as untrusted input
- `CTR-E17-F08-T01` Dashboard edit flow: open a PR against the config file or store an audited override
- `CTR-E17-F08-T02` Conflict handling between file and server overrides

## CTR-REQ-024: All 30 agents are manifests that pass the conformance test; fused runs preserve per-agent attribution.

- `CTR-E01-F08-T04` M3 exit gate: all 30 agents pass manifest conformance and a per-agent evaluation floor
- `CTR-E05-F06-T01` Migrations: AgentManifest, AgentConfiguration, FusionGroup
- `CTR-E05-F06-T02` Migrations: AuditEvent (append-only) with actor, action, scope and SHA
- `CTR-E05-F06-T03` Migrations: EvalCorpus, EvalRun, EvalResult
- `CTR-E12-F01-T01` Manifest JSON schema: applicability, evidence by tier, rubric reference, severity map, budget, fusion, interview-rubric slot
- `CTR-E12-F01-T02` Agent registry loading versioned manifests
- `CTR-E12-F01-T03` Agent runtime: run one stage with context policy, timeout and budget
- `CTR-E12-F01-T04` Manifest conformance test harness
- `CTR-E15-F01-T01` [01 SpecTrace] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F01-T02` [01 SpecTrace] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F01-T03` [01 SpecTrace] Tier 0 baseline: linked issues and Projects, Gherkin feature files, requirement trace
- `CTR-E15-F01-T04` [01 SpecTrace] Enhanced evidence from customer CI: test-runner results for business invariants
- `CTR-E15-F01-T05` [01 SpecTrace] Interview rubric for the Tech Writer
- `CTR-E15-F01-T06` [01 SpecTrace] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F02-T01` [02 ArchGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F02-T02` [02 ArchGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F02-T03` [02 ArchGuard] Tier 0 baseline: dependency-cruiser/Madge, go list, cargo metadata, tree-sitter import graph, Mermaid
- `CTR-E15-F02-T04` [02 ArchGuard] Enhanced evidence from customer CI: ArchUnit on compiled Java
- `CTR-E15-F02-T05` [02 ArchGuard] Interview rubric for the Tech Writer
- `CTR-E15-F02-T06` [02 ArchGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F03-T01` [03 CleanCode] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F03-T02` [03 CleanCode] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F03-T03` [03 CleanCode] Tier 0 baseline: Ruff, ESLint (platform config on forks), Radon, jscpd
- `CTR-E15-F03-T04` [03 CleanCode] Enhanced evidence from customer CI: Clippy, full golangci-lint, SonarQube/SonarCloud import
- `CTR-E15-F03-T05` [03 CleanCode] Interview rubric for the Tech Writer
- `CTR-E15-F03-T06` [03 CleanCode] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F04-T01` [04 VisualGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F04-T02` [04 VisualGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F04-T03` [04 VisualGuard] Tier 0 baseline: Stylelint, design-token checks
- `CTR-E15-F04-T04` [04 VisualGuard] Enhanced evidence from customer CI: Storybook with Playwright screenshots, pixelmatch or Chromatic
- `CTR-E15-F04-T05` [04 VisualGuard] Interview rubric for the Tech Writer
- `CTR-E15-F04-T06` [04 VisualGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F05-T01` [05 JourneyWise] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F05-T02` [05 JourneyWise] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F05-T03` [05 JourneyWise] Tier 0 baseline: flow and UI-state review, analytics event schemas
- `CTR-E15-F05-T04` [05 JourneyWise] Enhanced evidence from customer CI: Playwright journeys, screenshots and traces
- `CTR-E15-F05-T05` [05 JourneyWise] Interview rubric for the Tech Writer
- `CTR-E15-F05-T06` [05 JourneyWise] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F06-T01` [06 AccessFirst] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F06-T02` [06 AccessFirst] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F06-T03` [06 AccessFirst] Tier 0 baseline: static semantics and ARIA lint, WCAG rule mapping
- `CTR-E15-F06-T04` [06 AccessFirst] Enhanced evidence from customer CI: axe-core, Pa11y, Playwright keyboard and focus tests
- `CTR-E15-F06-T05` [06 AccessFirst] Interview rubric for the Tech Writer
- `CTR-E15-F06-T06` [06 AccessFirst] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F07-T01` [07 FrontendForge] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F07-T02` [07 FrontendForge] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F07-T03` [07 FrontendForge] Tier 0 baseline: ESLint framework plugins
- `CTR-E15-F07-T04` [07 FrontendForge] Enhanced evidence from customer CI: tsc, Vitest/Jest with Testing Library, framework builds
- `CTR-E15-F07-T05` [07 FrontendForge] Interview rubric for the Tech Writer
- `CTR-E15-F07-T06` [07 FrontendForge] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F08-T01` [08 APIShield] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F08-T02` [08 APIShield] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F08-T03` [08 APIShield] Tier 0 baseline: Spectral, OpenAPI diff
- `CTR-E15-F08-T04` [08 APIShield] Enhanced evidence from customer CI: Schemathesis, Pact, Newman
- `CTR-E15-F08-T05` [08 APIShield] Interview rubric for the Tech Writer
- `CTR-E15-F08-T06` [08 APIShield] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F09-T01` [09 DataGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F09-T02` [09 DataGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F09-T03` [09 DataGuard] Tier 0 baseline: SQLFluff, migration diff analysis
- `CTR-E15-F09-T04` [09 DataGuard] Enhanced evidence from customer CI: migrations on temporary databases, EXPLAIN, pgTAP
- `CTR-E15-F09-T05` [09 DataGuard] Interview rubric for the Tech Writer
- `CTR-E15-F09-T06` [09 DataGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F10-T01` [11 TrustKeeper] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F10-T02` [11 TrustKeeper] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F10-T03` [11 TrustKeeper] Tier 0 baseline: OPA/Rego policy evaluation, ASVS mapping, Presidio on text outputs
- `CTR-E15-F10-T04` [11 TrustKeeper] Enhanced evidence from customer CI: OAuth/OIDC harnesses, authenticated cross-tenant API tests
- `CTR-E15-F10-T05` [11 TrustKeeper] Interview rubric for the Tech Writer
- `CTR-E15-F10-T06` [11 TrustKeeper] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F11-T01` [12 PerfLens] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F11-T02` [12 PerfLens] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F11-T03` [12 PerfLens] Tier 0 baseline: complexity and data-access-pattern review
- `CTR-E15-F11-T04` [12 PerfLens] Enhanced evidence from customer CI: k6, Lighthouse CI, hyperfine/Criterion.rs/JMH, profilers
- `CTR-E15-F11-T05` [12 PerfLens] Interview rubric for the Tech Writer
- `CTR-E15-F11-T06` [12 PerfLens] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F12-T01` [13 ScaleArchitect] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F12-T02` [13 ScaleArchitect] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F12-T03` [13 ScaleArchitect] Tier 0 baseline: HPA manifest validation, queue and cache configuration review
- `CTR-E15-F12-T04` [13 ScaleArchitect] Enhanced evidence from customer CI: k6 stress tests, Toxiproxy, broker diagnostics
- `CTR-E15-F12-T05` [13 ScaleArchitect] Interview rubric for the Tech Writer
- `CTR-E15-F12-T06` [13 ScaleArchitect] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F13-T01` [14 ResilienceGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F13-T02` [14 ResilienceGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F13-T03` [14 ResilienceGuard] Tier 0 baseline: retry-policy and error-taxonomy validator
- `CTR-E15-F13-T04` [14 ResilienceGuard] Enhanced evidence from customer CI: Toxiproxy, Chaos Mesh/Litmus, fault-hook tests
- `CTR-E15-F13-T05` [14 ResilienceGuard] Interview rubric for the Tech Writer
- `CTR-E15-F13-T06` [14 ResilienceGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F14-T01` [15 RaceWatch] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F14-T02` [15 RaceWatch] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F14-T03` [15 RaceWatch] Tier 0 baseline: shared-state and locking review
- `CTR-E15-F14-T04` [15 RaceWatch] Enhanced evidence from customer CI: Go race detector, ThreadSanitizer, Loom, jcstress
- `CTR-E15-F14-T05` [15 RaceWatch] Interview rubric for the Tech Writer
- `CTR-E15-F14-T06` [15 RaceWatch] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F15-T01` [17 PlatformScout] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F15-T02` [17 PlatformScout] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F15-T03` [17 PlatformScout] Tier 0 baseline: Browserslist/caniuse-lite feature checks
- `CTR-E15-F15-T04` [17 PlatformScout] Enhanced evidence from customer CI: Playwright browser projects, Actions matrix builds, emulators, BrowserStack/Sauce Labs
- `CTR-E15-F15-T05` [17 PlatformScout] Interview rubric for the Tech Writer
- `CTR-E15-F15-T06` [17 PlatformScout] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F16-T01` [19 InfraSentry] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F16-T02` [19 InfraSentry] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F16-T03` [19 InfraSentry] Tier 0 baseline: TFLint, Checkov/Trivy config scans, kubeconform, Helm lint/template, Conftest
- `CTR-E15-F16-T04` [19 InfraSentry] Enhanced evidence from customer CI: Terraform/OpenTofu validate and plan (needs provider plugins)
- `CTR-E15-F16-T05` [19 InfraSentry] Interview rubric for the Tech Writer
- `CTR-E15-F16-T06` [19 InfraSentry] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F17-T01` [20 SignalWatch] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F17-T02` [20 SignalWatch] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F17-T03` [20 SignalWatch] Tier 0 baseline: promtool, structured-log schema validation
- `CTR-E15-F17-T04` [20 SignalWatch] Enhanced evidence from customer CI: telemetry integration tests, Grafana/Prometheus comparisons
- `CTR-E15-F17-T05` [20 SignalWatch] Interview rubric for the Tech Writer
- `CTR-E15-F17-T06` [20 SignalWatch] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F18-T01` [22 DataSteward] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F18-T02` [22 DataSteward] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F18-T03` [22 DataSteward] Tier 0 baseline: data-classification rules, retention and deletion path review, dbt project parsing
- `CTR-E15-F18-T04` [22 DataSteward] Enhanced evidence from customer CI: Great Expectations/Pandera, dbt tests, retention harnesses
- `CTR-E15-F18-T05` [22 DataSteward] Interview rubric for the Tech Writer
- `CTR-E15-F18-T06` [22 DataSteward] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F19-T01` [23 DocSmith] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F19-T02` [23 DocSmith] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F19-T03` [23 DocSmith] Tier 0 baseline: Vale, markdownlint, internal link checks
- `CTR-E15-F19-T04` [23 DocSmith] Enhanced evidence from customer CI: external link checks, TypeDoc/Sphinx builds, example tests
- `CTR-E15-F19-T05` [23 DocSmith] Interview rubric for the Tech Writer
- `CTR-E15-F19-T06` [23 DocSmith] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F20-T01` [24 LocaleGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F20-T02` [24 LocaleGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F20-T03` [24 LocaleGuard] Tier 0 baseline: FormatJS/i18next validation, ICU MessageFormat, CLDR data, hardcoded-string detection
- `CTR-E15-F20-T04` [24 LocaleGuard] Enhanced evidence from customer CI: Playwright pseudo-localization and RTL tests
- `CTR-E15-F20-T05` [24 LocaleGuard] Interview rubric for the Tech Writer
- `CTR-E15-F20-T06` [24 LocaleGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F21-T01` [25 PolicyAudit] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F21-T02` [25 PolicyAudit] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F21-T03` [25 PolicyAudit] Tier 0 baseline: ScanCode, REUSE, SPDX normalization, OPA control mappings
- `CTR-E15-F21-T04` [25 PolicyAudit] Enhanced evidence from customer CI: SBOM and license reports from CI
- `CTR-E15-F21-T05` [25 PolicyAudit] Interview rubric for the Tech Writer
- `CTR-E15-F21-T06` [25 PolicyAudit] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F22-T01` [26 ModelGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F22-T02` [26 ModelGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F22-T03` [26 ModelGuard] Tier 0 baseline: prompt and template diff review, output-schema checks, token-cost estimate
- `CTR-E15-F22-T04` [26 ModelGuard] Enhanced evidence from customer CI: promptfoo, DeepEval, garak with customer keys
- `CTR-E15-F22-T05` [26 ModelGuard] Interview rubric for the Tech Writer
- `CTR-E15-F22-T06` [26 ModelGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F23-T01` [27 CostWise] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F23-T02` [27 CostWise] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F23-T03` [27 CostWise] Tier 0 baseline: Infracost (pricing API via the platform proxy), model token-cost estimator
- `CTR-E15-F23-T04` [27 CostWise] Enhanced evidence from customer CI: OpenCost, read-only cloud billing APIs, resource profilers
- `CTR-E15-F23-T05` [27 CostWise] Interview rubric for the Tech Writer
- `CTR-E15-F23-T06` [27 CostWise] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F24-T01` [28 ReleaseGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F24-T02` [28 ReleaseGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F24-T03` [28 ReleaseGuard] Tier 0 baseline: oasdiff, buf breaking, Changesets/semantic-release checks, export-surface diff
- `CTR-E15-F24-T04` [28 ReleaseGuard] Enhanced evidence from customer CI: cargo-semver-checks, migration and compatibility tests
- `CTR-E15-F24-T05` [28 ReleaseGuard] Interview rubric for the Tech Writer
- `CTR-E15-F24-T06` [28 ReleaseGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F25-T01` [29 RecoveryGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F25-T02` [29 RecoveryGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F25-T03` [29 RecoveryGuard] Tier 0 baseline: backup and DR configuration review (restic, Borg, pgBackRest, Velero)
- `CTR-E15-F25-T04` [29 RecoveryGuard] Enhanced evidence from customer CI: restore drills in isolated environments, RPO/RTO measurements
- `CTR-E15-F25-T05` [29 RecoveryGuard] Interview rubric for the Tech Writer
- `CTR-E15-F25-T06` [29 RecoveryGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F26-T01` Registry conformance test enforcing exactly 30 agents
- `CTR-E15-F26-T02` Conformance gate in CI for manifest changes
- `CTR-E15-F27-T01` Fusion executor: one call evaluates several fusion-eligible rubrics
- `CTR-E15-F27-T02` Split fused findings back to their owning agents
- `CTR-E15-F27-T03` Dedicated calls for agents 09, 10, 11 and any mandatory agent
- `CTR-E15-F27-T04` Fusion attribution and quality tests
- `CTR-E15-F27-T05` Preset: Budget optimized (router → conditional escalation, fusion on)

## CTR-REQ-025: Every finding carries an evidence level; model_inferred findings cannot block by default.

- `CTR-E05-F03-T01` Migrations: Finding, FindingEvidence, FindingVote, ResolutionEvent, ConsensusDecision
- `CTR-E05-F03-T02` Migrations: GitHubPublication, ReviewCheck, FeedbackSignal, Suppression, Override
- `CTR-E08-F05-T01` SARIF normalizer into EvidenceArtifact
- `CTR-E08-F05-T02` JUnit and coverage normalizers
- `CTR-E08-F05-T03` JSON normalizer for tool outputs
- `CTR-E08-F05-T04` Evidence store bound to the head SHA with per-tenant encryption
- `CTR-E08-F06-T01` Tool-pack framework: tool, version, config, sandbox invocation and normalizer mapping
- `CTR-E08-F06-T02` ThreatSentinel pack: Semgrep and Gitleaks
- `CTR-E08-F06-T03` SupplyShield pack: OSV-Scanner, Trivy filesystem and Syft
- `CTR-E08-F06-T04` PipelineGuard pack: actionlint, zizmor and Hadolint
- `CTR-E08-F06-T05` TestPilot pack: changed-code-to-test mapping and existing check-run results
- `CTR-E08-F06-T06` Tool version pinning and update process
- `CTR-E09-F01-T01` Finding schema with the four evidence levels
- `CTR-E09-F01-T02` Evidence-level assignment rules by evidence source
- `CTR-E09-F03-T01` Agent decision as a policy function of findings and mandatory-tool status
- `CTR-E09-F03-T02` Blocking threshold: model_inferred findings cannot block by default
- `CTR-E16-F03-T01` POST /evidence/uploads authenticated with an Actions OIDC token
- `CTR-E16-F03-T02` Bind uploads to installation, repository and head SHA; reject mismatches
- `CTR-E16-F03-T03` Action uploads normalized evidence (SARIF, JUnit, coverage, JSON)
- `CTR-E16-F04-T01` Ingest existing code-scanning alerts
- `CTR-E16-F04-T02` Ingest other apps' check-run annotations as evidence
- `CTR-E16-F04-T03` Ingest workflow artifacts
- `CTR-E18-F07-T01` Finding detail: file and line, evidence level, tool output, patch and history
- `CTR-E18-F07-T02` Reverify and dismiss actions (POST /findings/{id}/reverify and /dismiss)

## CTR-REQ-026: The evaluation harness runs in CI; prompt, model, manifest and workflow changes cannot merge with a precision regression; metrics are reported per preset.

- `CTR-E01-F08-T02` M1 exit gate: accurate inline suggestions on the platform's own PRs; baseline precision and cost per PR recorded
- `CTR-E09-F07-T01` Capture feedback signals: thread resolution, applied suggestions, reactions, dismissals, overrides
- `CTR-E09-F07-T02` Learned suppressions with expiry and audit
- `CTR-E09-F07-T03` /review dismiss <reason> recorded as feedback
- `CTR-E11-F01-T01` Corpus format: PR snapshot plus expected findings and labels
- `CTR-E11-F01-T02` Mine reverted bug-fix PRs for the M1 disciplines
- `CTR-E11-F01-T03` Seeded vulnerabilities for each M1 discipline
- `CTR-E11-F01-T04` Clean PRs for false-positive measurement
- `CTR-E11-F02-T01` Harness: replay the corpus through the pipeline (mock and live)
- `CTR-E11-F02-T02` Metrics from §18A by agent, preset and model
- `CTR-E11-F02-T03` Record the M1 baseline: precision and cost per PR
- `CTR-E11-F03-T01` Smoke suite on every pull request to completetech-review
- `CTR-E11-F03-T02` Nightly full suite and pre-release run
- `CTR-E11-F03-T03` Regression gate for prompt, model, manifest and workflow changes
- `CTR-E11-F04-T01` ADR: quality targets set from the M1 baseline
- `CTR-E11-F04-T02` Spike: choose a public code-review benchmark and build an adapter
- `CTR-E11-F05-T01` Per-agent precision series from feedback signals
- `CTR-E11-F05-T02` Acceptance-drop alerts
- `CTR-E18-F08-T01` Per-agent precision and acceptance, comments per PR, false-block rate, evaluation trends
- `CTR-E18-F08-T02` Quality alerts surfaced in the dashboard

## CTR-REQ-027: Inline comments respect the noise budget; fingerprints are never re-posted on later pushes.

- `CTR-E01-F08-T02` M1 exit gate: accurate inline suggestions on the platform's own PRs; baseline precision and cost per PR recorded
- `CTR-E09-F02-T01` Stable fingerprint algorithm
- `CTR-E09-F02-T02` Line anchoring across commits with resolved and regressed detection
- `CTR-E09-F05-T01` Finding lifecycle state machine
- `CTR-E09-F05-T02` Deduplicate across models while keeping disagreements
- `CTR-E10-F04-T01` Noise budget: severity, confidence and evidence thresholds; 10 inline comments by default
- `CTR-E10-F04-T02` Never re-post a fingerprint on a later push

## CTR-REQ-028: Published text is sanitized (mentions, external images, non-allowlisted links, raw HTML).

- `CTR-E10-F05-T01` Sanitize published text: mentions, external images, links, raw HTML, length
- `CTR-E10-F05-T02` Sanitizer fuzz and regression tests
- `CTR-E21-F04-T01` Prompt-injection corpus and defenses: repository text as data; AI-addressed text becomes a finding
- `CTR-E21-F04-T02` Read-only retrieval tools scoped to the snapshot; no network, credentials or publishing
- `CTR-E21-F04-T03` Output validation and sanitization regression suite

## CTR-REQ-029: GitHub reviews default to COMMENT; APPROVE and REQUEST_CHANGES require organization opt-in, are path-scoped and are dismissed or superseded on new pushes.

- `CTR-E10-F01-T01` Consolidated review composer: summary plus inline comments
- `CTR-E10-F01-T02` COMMENT by default; review event from organization policy
- `CTR-E10-F07-T01` Dismiss or supersede the app's own stale reviews on new pushes
- `CTR-E10-F07-T02` Stale-review handling tests
- `CTR-E10-F08-T01` Opt-in configuration, path allowlist and automatic dismissal on new pushes
- `CTR-E10-F08-T02` Test: the default configuration never approves

## CTR-REQ-030: Incomplete states under fail-closed can be overridden only by authorized roles, with an audit record.

- `CTR-E03-F06-T01` Role model for the §1 roles plus Plan approver
- `CTR-E03-F06-T02` Authorization middleware: deny-by-default, audited decisions
- `CTR-E03-F06-T03` Command authorization against the actor's live repository permission
- `CTR-E03-F06-T04` RBAC test matrix for every sensitive action
- `CTR-E07-F09-T01` Command grammar: /review, /review full, /review override <reason>, /review dismiss <reason>
- `CTR-E07-F09-T02` Authorize commands against the actor's live repository permission
- `CTR-E09-F04-T01` Workflow state from agent decisions
- `CTR-E09-F04-T02` Map workflow state to check conclusion and review event, including fail-open and fail-closed
- `CTR-E13-F06-T01` Pre-reservation checks: authorization, capability, region, budget and health
- `CTR-E13-F06-T02` Approved fallback lists with independence revalidation
- `CTR-E13-F06-T03` Failure modes: fail_closed, fail_open and fail_closed_for_mandatory
- `CTR-E13-F06-T04` Bounded retries, circuit breakers, rate-limit backoff and checkpoints
- `CTR-E17-F05-T01` /review override and the check-run override action for authorized roles
- `CTR-E17-F05-T02` Override audit record: actor, reason, scope and SHA

## CTR-REQ-031: No subscription-backed connector is enabled unless the provider's terms permit it; Anthropic models are served through API keys or supported cloud providers.

- `CTR-E06-F03-T01` Anthropic adapter through a Claude Console API key
- `CTR-E06-F05-T01` Connector guard: subscription-backed connectors require a recorded terms review
- `CTR-E06-F05-T02` Terms-review record template and the first records for launch providers
- `CTR-E06-F08-T01` Cloud routes for Anthropic models
- `CTR-E06-F08-T02` Cloud routes pass conformance
- `CTR-E21-F09-T01` Provider-terms records: training, retention (including zero-retention) and region
- `CTR-E21-F09-T02` Terms re-check before commercial launch

## CTR-REQ-032: Customers see a review-unit quote before a run starts.

- `CTR-E14-F02-T01` Review-unit formula: diff statistics times preset depth factor (published)
- `CTR-E14-F02-T02` POST /review-runs/quote
- `CTR-E14-F02-T03` Show the quote before a run starts

## CTR-REQ-033: Untrusted code, including repository-controlled tool configuration, runs only in microVM- or gVisor-class isolation without secrets.

- `CTR-E08-F01-T01` Sandbox runner with microVM or gVisor isolation and read-only snapshots
- `CTR-E08-F01-T02` Hard CPU, memory, filesystem and time limits
- `CTR-E08-F01-T03` Isolation test suite: no secrets, no host access, egress only through the proxy
- `CTR-E08-F02-T01` Egress proxy allowlist: vulnerability databases, package metadata, pricing APIs
- `CTR-E08-F02-T02` Proxy deny tests and audit logs
- `CTR-E08-F03-T01` Fork PRs use platform-supplied tool configuration
- `CTR-E08-F03-T02` Install scripts never run (npm, pip, cargo, go)

## CTR-REQ-034: The review app and the planner app are separate GitHub Apps; the review app holds no issue, milestone or Project write permission.

- `CTR-E03-F01-T01` Review app manifest as code
- `CTR-E03-F01-T02` Register the development review app under CompleteTech-Review
- `CTR-E03-F01-T03` Permission test: the review app cannot write issues, milestones or Projects
- `CTR-E03-F02-T01` Planner app manifest as code
- `CTR-E03-F02-T02` Register the development planner app under CompleteTech-Review
- `CTR-E03-F02-T03` Permission test: the planner app cannot write code, reviews or checks
- `CTR-E22-F07-T01` Document the planner app as included in the plan
- `CTR-E22-F07-T02` Planner permissions explained on the listing

## CTR-REQ-035: A Tech Writer session asks at most three questions per round, labels options with reasons and records how answers change the engaged specialists.

- `CTR-E15-F01-T05` [01 SpecTrace] Interview rubric for the Tech Writer
- `CTR-E15-F02-T05` [02 ArchGuard] Interview rubric for the Tech Writer
- `CTR-E15-F03-T05` [03 CleanCode] Interview rubric for the Tech Writer
- `CTR-E15-F04-T05` [04 VisualGuard] Interview rubric for the Tech Writer
- `CTR-E15-F05-T05` [05 JourneyWise] Interview rubric for the Tech Writer
- `CTR-E15-F06-T05` [06 AccessFirst] Interview rubric for the Tech Writer
- `CTR-E15-F07-T05` [07 FrontendForge] Interview rubric for the Tech Writer
- `CTR-E15-F08-T05` [08 APIShield] Interview rubric for the Tech Writer
- `CTR-E15-F09-T05` [09 DataGuard] Interview rubric for the Tech Writer
- `CTR-E15-F10-T05` [11 TrustKeeper] Interview rubric for the Tech Writer
- `CTR-E15-F11-T05` [12 PerfLens] Interview rubric for the Tech Writer
- `CTR-E15-F12-T05` [13 ScaleArchitect] Interview rubric for the Tech Writer
- `CTR-E15-F13-T05` [14 ResilienceGuard] Interview rubric for the Tech Writer
- `CTR-E15-F14-T05` [15 RaceWatch] Interview rubric for the Tech Writer
- `CTR-E15-F15-T05` [17 PlatformScout] Interview rubric for the Tech Writer
- `CTR-E15-F16-T05` [19 InfraSentry] Interview rubric for the Tech Writer
- `CTR-E15-F17-T05` [20 SignalWatch] Interview rubric for the Tech Writer
- `CTR-E15-F18-T05` [22 DataSteward] Interview rubric for the Tech Writer
- `CTR-E15-F19-T05` [23 DocSmith] Interview rubric for the Tech Writer
- `CTR-E15-F20-T05` [24 LocaleGuard] Interview rubric for the Tech Writer
- `CTR-E15-F21-T05` [25 PolicyAudit] Interview rubric for the Tech Writer
- `CTR-E15-F22-T05` [26 ModelGuard] Interview rubric for the Tech Writer
- `CTR-E15-F23-T05` [27 CostWise] Interview rubric for the Tech Writer
- `CTR-E15-F24-T05` [28 ReleaseGuard] Interview rubric for the Tech Writer
- `CTR-E15-F25-T05` [29 RecoveryGuard] Interview rubric for the Tech Writer
- `CTR-E15-F28-T02` [10 ThreatSentinel] Interview rubric for the Tech Writer
- `CTR-E15-F28-T04` [21 SupplyShield] Interview rubric for the Tech Writer
- `CTR-E15-F28-T06` [18 PipelineGuard] Interview rubric for the Tech Writer
- `CTR-E15-F28-T08` [16 TestPilot] Interview rubric for the Tech Writer
- `CTR-E15-F28-T10` [30 ShipReady] Interview rubric for the Tech Writer
- `CTR-E19-F02-T01` Round composer: at most three questions, each owned by one specialist
- `CTR-E19-F02-T02` Option labels with reasons, a Not sure option and Why it matters
- `CTR-E19-F04-T01` Steering: answers change engaged specialists and the next questions
- `CTR-E19-F04-T02` Engaged-count rule: specialists that asked a question or made a recommendation

## CTR-REQ-036: Every draft scope is checked by a verifier-tier model from a different vendor; contradictions are fixed and unsupported statements are marked proposed.

- `CTR-E11-F06-T01` Scoping corpus: recorded interviews with known answers
- `CTR-E11-F06-T02` Metrics: contradictions caught, requirement coverage, rounds to complete scope
- `CTR-E19-F06-T01` Verifier-tier check of each draft against all answers
- `CTR-E19-F06-T02` Contradictions fixed; unsupported statements moved to proposed

## CTR-REQ-037: The specialist count in each draft equals the number of specialists that asked a question or made a recommendation.

- `CTR-E19-F04-T01` Steering: answers change engaged specialists and the next questions
- `CTR-E19-F04-T02` Engaged-count rule: specialists that asked a question or made a recommendation
- `CTR-E19-F07-T01` Recommendations with tick-to-accept; accepted items become requirements
- `CTR-E19-F07-T02` Recommendation labels and sources

## CTR-REQ-038: Nothing beyond comments is created until a user with write access approves a specific draft version; other approvals are rejected and audited.

- `CTR-E01-F08-T05` M4 exit gate: organization policy cannot be bypassed; Tech Writer writes only after approval and reads back
- `CTR-E19-F03-T01` Command grammar: /answer 5A 6C, /answer 5 <text>, /write, /approve-plan
- `CTR-E19-F03-T02` Checkbox edits on round comments parsed as answers
- `CTR-E19-F03-T03` Actor authorization: issue author or write access for answers; write access for approval
- `CTR-E19-F09-T01` Approval gate: nothing beyond comments until approval
- `CTR-E19-F09-T02` Approval bound to the draft version; later drafts need new approval; rejections audited
- `CTR-E19-F13-T01` planner_writes=false posts comments only
- `CTR-E19-F13-T02` Dry-run tests

## CTR-REQ-039: Plan creation is idempotent: no duplicate issues, edges, milestones, fields or views, and no existing view is overwritten.

- `CTR-E19-F10-T01` Inventory and a create, update or no-op diff against the customer repository
- `CTR-E19-F10-T02` Create labels, issues, sub-issue and blocked-by edges without duplicates
- `CTR-E19-F10-T03` Milestones, Project, fields and items, resolving IDs live
- `CTR-E19-F10-T04` Read back every object; repair narrowly; paced writes
- `CTR-E19-F11-T01` Project fields: Level, Component, Priority, Readiness, Readiness Note, Size, Release, Specialists
- `CTR-E19-F11-T02` Six default views created additively; never overwrite an existing view

## CTR-REQ-040: Every created object is read back before the receipt is posted; the receipt's counts match the approved draft.

- `CTR-E01-F08-T05` M4 exit gate: organization policy cannot be bypassed; Tech Writer writes only after approval and reads back
- `CTR-E19-F10-T01` Inventory and a create, update or no-op diff against the customer repository
- `CTR-E19-F10-T02` Create labels, issues, sub-issue and blocked-by edges without duplicates
- `CTR-E19-F10-T03` Milestones, Project, fields and items, resolving IDs live
- `CTR-E19-F10-T04` Read back every object; repair narrowly; paced writes
- `CTR-E19-F12-T01` Receipt: created objects, number ranges, link counts, ready items and the first view
- `CTR-E19-F12-T02` Receipt for partial failure

## CTR-REQ-041: Each decided requirement maps to at least one task, and each task traces to a requirement or a specialist's operational need.

- `CTR-E19-F05-T01` Draft scope: summary and requirements register (key, source, status)
- `CTR-E19-F05-T02` Draft versioning: /answer rewrites as the next draft number
- `CTR-E19-F07-T01` Recommendations with tick-to-accept; accepted items become requirements
- `CTR-E19-F07-T02` Recommendation labels and sources
- `CTR-E19-F08-T01` Plan generation: Program, epics, features, tasks and milestones
- `CTR-E19-F08-T02` Triage: priority, readiness with notes, size (proposed) and the critical path
- `CTR-E19-F08-T03` Coverage check: each decided requirement maps to a task; each task traces

## CTR-REQ-042: Agents in a linked issue's Specialists field are added to the routing floor and never remove an agent.

- `CTR-E07-F11-T01` Add agents from linked issues' Specialists field to the routing floor
- `CTR-E07-F11-T02` Test: the Specialists field never removes an agent
- `CTR-E19-F15-T01` Set the Specialists field on created items from engaged specialists
- `CTR-E19-F15-T02` End-to-end test: a PR closing a planned issue gets its specialists

## CTR-REQ-043: Thirty named specialist disciplines defined as versioned manifests on one shared runtime.

- `CTR-E12-F01-T01` Manifest JSON schema: applicability, evidence by tier, rubric reference, severity map, budget, fusion, interview-rubric slot
- `CTR-E12-F01-T02` Agent registry loading versioned manifests
- `CTR-E12-F01-T03` Agent runtime: run one stage with context policy, timeout and budget
- `CTR-E12-F01-T04` Manifest conformance test harness
- `CTR-E12-F02-T01` [10 ThreatSentinel] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F02-T02` [10 ThreatSentinel] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F02-T03` [10 ThreatSentinel] Tier 0 baseline: Semgrep, Gitleaks, threat-model template
- `CTR-E12-F02-T04` [10 ThreatSentinel] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F03-T01` [21 SupplyShield] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F03-T02` [21 SupplyShield] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F03-T03` [21 SupplyShield] Tier 0 baseline: OSV-Scanner, Dependency Review API, Trivy (filesystem), Syft
- `CTR-E12-F03-T04` [21 SupplyShield] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F04-T01` [18 PipelineGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F04-T02` [18 PipelineGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F04-T03` [18 PipelineGuard] Tier 0 baseline: actionlint, zizmor, Hadolint, Actions run history
- `CTR-E12-F04-T04` [18 PipelineGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F05-T01` [16 TestPilot] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F05-T02` [16 TestPilot] Review rubric, prompt template and finding-schema extensions
- `CTR-E12-F05-T03` [16 TestPilot] Tier 0 baseline: changed-code-to-test mapping, existing check-run results
- `CTR-E12-F05-T04` [16 TestPilot] Golden-corpus cases and per-agent evaluation floor
- `CTR-E12-F06-T01` [30 ShipReady] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E12-F06-T02` [30 ShipReady] Deterministic readiness aggregation (policy function)
- `CTR-E12-F06-T03` [30 ShipReady] Readiness narrative and specialist coverage summary
- `CTR-E12-F06-T04` [30 ShipReady] Required checks and rulesets inspection
- `CTR-E12-F06-T05` [30 ShipReady] Golden-corpus cases and evaluation floor
- `CTR-E15-F01-T01` [01 SpecTrace] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F01-T02` [01 SpecTrace] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F01-T03` [01 SpecTrace] Tier 0 baseline: linked issues and Projects, Gherkin feature files, requirement trace
- `CTR-E15-F01-T04` [01 SpecTrace] Enhanced evidence from customer CI: test-runner results for business invariants
- `CTR-E15-F01-T05` [01 SpecTrace] Interview rubric for the Tech Writer
- `CTR-E15-F01-T06` [01 SpecTrace] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F02-T01` [02 ArchGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F02-T02` [02 ArchGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F02-T03` [02 ArchGuard] Tier 0 baseline: dependency-cruiser/Madge, go list, cargo metadata, tree-sitter import graph, Mermaid
- `CTR-E15-F02-T04` [02 ArchGuard] Enhanced evidence from customer CI: ArchUnit on compiled Java
- `CTR-E15-F02-T05` [02 ArchGuard] Interview rubric for the Tech Writer
- `CTR-E15-F02-T06` [02 ArchGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F03-T01` [03 CleanCode] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F03-T02` [03 CleanCode] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F03-T03` [03 CleanCode] Tier 0 baseline: Ruff, ESLint (platform config on forks), Radon, jscpd
- `CTR-E15-F03-T04` [03 CleanCode] Enhanced evidence from customer CI: Clippy, full golangci-lint, SonarQube/SonarCloud import
- `CTR-E15-F03-T05` [03 CleanCode] Interview rubric for the Tech Writer
- `CTR-E15-F03-T06` [03 CleanCode] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F04-T01` [04 VisualGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F04-T02` [04 VisualGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F04-T03` [04 VisualGuard] Tier 0 baseline: Stylelint, design-token checks
- `CTR-E15-F04-T04` [04 VisualGuard] Enhanced evidence from customer CI: Storybook with Playwright screenshots, pixelmatch or Chromatic
- `CTR-E15-F04-T05` [04 VisualGuard] Interview rubric for the Tech Writer
- `CTR-E15-F04-T06` [04 VisualGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F05-T01` [05 JourneyWise] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F05-T02` [05 JourneyWise] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F05-T03` [05 JourneyWise] Tier 0 baseline: flow and UI-state review, analytics event schemas
- `CTR-E15-F05-T04` [05 JourneyWise] Enhanced evidence from customer CI: Playwright journeys, screenshots and traces
- `CTR-E15-F05-T05` [05 JourneyWise] Interview rubric for the Tech Writer
- `CTR-E15-F05-T06` [05 JourneyWise] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F06-T01` [06 AccessFirst] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F06-T02` [06 AccessFirst] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F06-T03` [06 AccessFirst] Tier 0 baseline: static semantics and ARIA lint, WCAG rule mapping
- `CTR-E15-F06-T04` [06 AccessFirst] Enhanced evidence from customer CI: axe-core, Pa11y, Playwright keyboard and focus tests
- `CTR-E15-F06-T05` [06 AccessFirst] Interview rubric for the Tech Writer
- `CTR-E15-F06-T06` [06 AccessFirst] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F07-T01` [07 FrontendForge] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F07-T02` [07 FrontendForge] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F07-T03` [07 FrontendForge] Tier 0 baseline: ESLint framework plugins
- `CTR-E15-F07-T04` [07 FrontendForge] Enhanced evidence from customer CI: tsc, Vitest/Jest with Testing Library, framework builds
- `CTR-E15-F07-T05` [07 FrontendForge] Interview rubric for the Tech Writer
- `CTR-E15-F07-T06` [07 FrontendForge] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F08-T01` [08 APIShield] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F08-T02` [08 APIShield] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F08-T03` [08 APIShield] Tier 0 baseline: Spectral, OpenAPI diff
- `CTR-E15-F08-T04` [08 APIShield] Enhanced evidence from customer CI: Schemathesis, Pact, Newman
- `CTR-E15-F08-T05` [08 APIShield] Interview rubric for the Tech Writer
- `CTR-E15-F08-T06` [08 APIShield] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F09-T01` [09 DataGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F09-T02` [09 DataGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F09-T03` [09 DataGuard] Tier 0 baseline: SQLFluff, migration diff analysis
- `CTR-E15-F09-T04` [09 DataGuard] Enhanced evidence from customer CI: migrations on temporary databases, EXPLAIN, pgTAP
- `CTR-E15-F09-T05` [09 DataGuard] Interview rubric for the Tech Writer
- `CTR-E15-F09-T06` [09 DataGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F10-T01` [11 TrustKeeper] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F10-T02` [11 TrustKeeper] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F10-T03` [11 TrustKeeper] Tier 0 baseline: OPA/Rego policy evaluation, ASVS mapping, Presidio on text outputs
- `CTR-E15-F10-T04` [11 TrustKeeper] Enhanced evidence from customer CI: OAuth/OIDC harnesses, authenticated cross-tenant API tests
- `CTR-E15-F10-T05` [11 TrustKeeper] Interview rubric for the Tech Writer
- `CTR-E15-F10-T06` [11 TrustKeeper] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F11-T01` [12 PerfLens] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F11-T02` [12 PerfLens] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F11-T03` [12 PerfLens] Tier 0 baseline: complexity and data-access-pattern review
- `CTR-E15-F11-T04` [12 PerfLens] Enhanced evidence from customer CI: k6, Lighthouse CI, hyperfine/Criterion.rs/JMH, profilers
- `CTR-E15-F11-T05` [12 PerfLens] Interview rubric for the Tech Writer
- `CTR-E15-F11-T06` [12 PerfLens] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F12-T01` [13 ScaleArchitect] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F12-T02` [13 ScaleArchitect] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F12-T03` [13 ScaleArchitect] Tier 0 baseline: HPA manifest validation, queue and cache configuration review
- `CTR-E15-F12-T04` [13 ScaleArchitect] Enhanced evidence from customer CI: k6 stress tests, Toxiproxy, broker diagnostics
- `CTR-E15-F12-T05` [13 ScaleArchitect] Interview rubric for the Tech Writer
- `CTR-E15-F12-T06` [13 ScaleArchitect] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F13-T01` [14 ResilienceGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F13-T02` [14 ResilienceGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F13-T03` [14 ResilienceGuard] Tier 0 baseline: retry-policy and error-taxonomy validator
- `CTR-E15-F13-T04` [14 ResilienceGuard] Enhanced evidence from customer CI: Toxiproxy, Chaos Mesh/Litmus, fault-hook tests
- `CTR-E15-F13-T05` [14 ResilienceGuard] Interview rubric for the Tech Writer
- `CTR-E15-F13-T06` [14 ResilienceGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F14-T01` [15 RaceWatch] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F14-T02` [15 RaceWatch] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F14-T03` [15 RaceWatch] Tier 0 baseline: shared-state and locking review
- `CTR-E15-F14-T04` [15 RaceWatch] Enhanced evidence from customer CI: Go race detector, ThreadSanitizer, Loom, jcstress
- `CTR-E15-F14-T05` [15 RaceWatch] Interview rubric for the Tech Writer
- `CTR-E15-F14-T06` [15 RaceWatch] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F15-T01` [17 PlatformScout] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F15-T02` [17 PlatformScout] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F15-T03` [17 PlatformScout] Tier 0 baseline: Browserslist/caniuse-lite feature checks
- `CTR-E15-F15-T04` [17 PlatformScout] Enhanced evidence from customer CI: Playwright browser projects, Actions matrix builds, emulators, BrowserStack/Sauce Labs
- `CTR-E15-F15-T05` [17 PlatformScout] Interview rubric for the Tech Writer
- `CTR-E15-F15-T06` [17 PlatformScout] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F16-T01` [19 InfraSentry] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F16-T02` [19 InfraSentry] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F16-T03` [19 InfraSentry] Tier 0 baseline: TFLint, Checkov/Trivy config scans, kubeconform, Helm lint/template, Conftest
- `CTR-E15-F16-T04` [19 InfraSentry] Enhanced evidence from customer CI: Terraform/OpenTofu validate and plan (needs provider plugins)
- `CTR-E15-F16-T05` [19 InfraSentry] Interview rubric for the Tech Writer
- `CTR-E15-F16-T06` [19 InfraSentry] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F17-T01` [20 SignalWatch] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F17-T02` [20 SignalWatch] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F17-T03` [20 SignalWatch] Tier 0 baseline: promtool, structured-log schema validation
- `CTR-E15-F17-T04` [20 SignalWatch] Enhanced evidence from customer CI: telemetry integration tests, Grafana/Prometheus comparisons
- `CTR-E15-F17-T05` [20 SignalWatch] Interview rubric for the Tech Writer
- `CTR-E15-F17-T06` [20 SignalWatch] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F18-T01` [22 DataSteward] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F18-T02` [22 DataSteward] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F18-T03` [22 DataSteward] Tier 0 baseline: data-classification rules, retention and deletion path review, dbt project parsing
- `CTR-E15-F18-T04` [22 DataSteward] Enhanced evidence from customer CI: Great Expectations/Pandera, dbt tests, retention harnesses
- `CTR-E15-F18-T05` [22 DataSteward] Interview rubric for the Tech Writer
- `CTR-E15-F18-T06` [22 DataSteward] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F19-T01` [23 DocSmith] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F19-T02` [23 DocSmith] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F19-T03` [23 DocSmith] Tier 0 baseline: Vale, markdownlint, internal link checks
- `CTR-E15-F19-T04` [23 DocSmith] Enhanced evidence from customer CI: external link checks, TypeDoc/Sphinx builds, example tests
- `CTR-E15-F19-T05` [23 DocSmith] Interview rubric for the Tech Writer
- `CTR-E15-F19-T06` [23 DocSmith] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F20-T01` [24 LocaleGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F20-T02` [24 LocaleGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F20-T03` [24 LocaleGuard] Tier 0 baseline: FormatJS/i18next validation, ICU MessageFormat, CLDR data, hardcoded-string detection
- `CTR-E15-F20-T04` [24 LocaleGuard] Enhanced evidence from customer CI: Playwright pseudo-localization and RTL tests
- `CTR-E15-F20-T05` [24 LocaleGuard] Interview rubric for the Tech Writer
- `CTR-E15-F20-T06` [24 LocaleGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F21-T01` [25 PolicyAudit] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F21-T02` [25 PolicyAudit] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F21-T03` [25 PolicyAudit] Tier 0 baseline: ScanCode, REUSE, SPDX normalization, OPA control mappings
- `CTR-E15-F21-T04` [25 PolicyAudit] Enhanced evidence from customer CI: SBOM and license reports from CI
- `CTR-E15-F21-T05` [25 PolicyAudit] Interview rubric for the Tech Writer
- `CTR-E15-F21-T06` [25 PolicyAudit] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F22-T01` [26 ModelGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F22-T02` [26 ModelGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F22-T03` [26 ModelGuard] Tier 0 baseline: prompt and template diff review, output-schema checks, token-cost estimate
- `CTR-E15-F22-T04` [26 ModelGuard] Enhanced evidence from customer CI: promptfoo, DeepEval, garak with customer keys
- `CTR-E15-F22-T05` [26 ModelGuard] Interview rubric for the Tech Writer
- `CTR-E15-F22-T06` [26 ModelGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F23-T01` [27 CostWise] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F23-T02` [27 CostWise] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F23-T03` [27 CostWise] Tier 0 baseline: Infracost (pricing API via the platform proxy), model token-cost estimator
- `CTR-E15-F23-T04` [27 CostWise] Enhanced evidence from customer CI: OpenCost, read-only cloud billing APIs, resource profilers
- `CTR-E15-F23-T05` [27 CostWise] Interview rubric for the Tech Writer
- `CTR-E15-F23-T06` [27 CostWise] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F24-T01` [28 ReleaseGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F24-T02` [28 ReleaseGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F24-T03` [28 ReleaseGuard] Tier 0 baseline: oasdiff, buf breaking, Changesets/semantic-release checks, export-surface diff
- `CTR-E15-F24-T04` [28 ReleaseGuard] Enhanced evidence from customer CI: cargo-semver-checks, migration and compatibility tests
- `CTR-E15-F24-T05` [28 ReleaseGuard] Interview rubric for the Tech Writer
- `CTR-E15-F24-T06` [28 ReleaseGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F25-T01` [29 RecoveryGuard] Manifest: applicability, evidence by tier, severity map and budget weight
- `CTR-E15-F25-T02` [29 RecoveryGuard] Review rubric, prompt template and finding-schema extensions
- `CTR-E15-F25-T03` [29 RecoveryGuard] Tier 0 baseline: backup and DR configuration review (restic, Borg, pgBackRest, Velero)
- `CTR-E15-F25-T04` [29 RecoveryGuard] Enhanced evidence from customer CI: restore drills in isolated environments, RPO/RTO measurements
- `CTR-E15-F25-T05` [29 RecoveryGuard] Interview rubric for the Tech Writer
- `CTR-E15-F25-T06` [29 RecoveryGuard] Golden-corpus cases and per-agent evaluation floor
- `CTR-E15-F28-T01` [10 ThreatSentinel] Enhanced evidence from customer CI: CodeQL (or its code-scanning alerts), OWASP ZAP
- `CTR-E15-F28-T02` [10 ThreatSentinel] Interview rubric for the Tech Writer
- `CTR-E15-F28-T03` [21 SupplyShield] Enhanced evidence from customer CI: Cosign verification and image scans of built artifacts
- `CTR-E15-F28-T04` [21 SupplyShield] Interview rubric for the Tech Writer
- `CTR-E15-F28-T05` [18 PipelineGuard] Enhanced evidence from customer CI: deployment smoke tests in disposable environments
- `CTR-E15-F28-T06` [18 PipelineGuard] Interview rubric for the Tech Writer
- `CTR-E15-F28-T07` [16 TestPilot] Enhanced evidence from customer CI: test runs, coverage, Hypothesis/fast-check, Stryker
- `CTR-E15-F28-T08` [16 TestPilot] Interview rubric for the Tech Writer
- `CTR-E15-F28-T09` [30 ShipReady] Enhanced evidence: artifact provenance and deployment health APIs
- `CTR-E15-F28-T10` [30 ShipReady] Interview rubric for the Tech Writer

## CTR-REQ-044: One orchestrator control plane with risk-aware, cost-aware routing and a centralized dashboard.

- `CTR-E07-F02-T01` Run state machine with execution status separate from decision (§6)
- `CTR-E07-F02-T02` Build the shared PR context once per run
- `CTR-E07-F02-T03` Inconclusive on failure: no pass without completed mandatory agents
- `CTR-E07-F02-T04` Agent runner for the M1 vertical slice (pre-Temporal)
- `CTR-E07-F05-T01` Routing table v1 as data, with floor evaluation
- `CTR-E07-F05-T02` Model router (router tier) may add agents or raise depth, never remove
- `CTR-E07-F05-T03` Routing decision record: agents, risk, tiers, fusion groups, justification
- `CTR-E07-F05-T04` Property test: the router never removes a floor or mandatory agent
- `CTR-E18-F01-T01` Design mockups for the §19 surfaces
- `CTR-E18-F01-T02` Next.js app shell with GitHub login and a tenant switcher
- `CTR-E18-F01-T03` Design tokens from Brand Standard v2
- `CTR-E18-F01-T04` Typed, authorized API layer for the dashboard
- `CTR-E18-F02-T01` Active, queued and completed reviews and blocked PRs
- `CTR-E18-F02-T02` Cost, provider-health and model-coverage panels
- `CTR-E18-F03-T01` Repository policy view: agents, models, presets, risk levels, budgets, thresholds, config source
- `CTR-E18-F03-T02` Policy change preview
- `CTR-E18-F04-T01` PR review view: workflow graph (React Flow), status and head SHA
- `CTR-E18-F04-T02` Blocking findings, estimated versus actual cost, and the review-unit quote
- `CTR-E18-F14-T01` Accessible status semantics for cards and timelines
- `CTR-E18-F14-T02` Automated axe checks in CI plus a manual keyboard audit

## CTR-REQ-045: Per-agent multi-turn, multi-model sequences: fresh or continued context, independent review, consensus, arbitration and remediation.

- `CTR-E01-F08-T03` M2 exit gate: two real providers plus mock pass conformance tests; independence rule enforced
- `CTR-E06-F07-T01` Second-vendor adapter named by the launch-providers ADR
- `CTR-E06-F07-T02` Second vendor passes conformance
- `CTR-E06-F10-T01` Tier mappings per organization, repository and agent
- `CTR-E06-F10-T02` Independence validation: verifier vendor differs from deep; same-model aliases are not independent
- `CTR-E06-F10-T03` Fail validation when an alias or capability cannot be resolved
- `CTR-E09-F06-T01` Consensus policies: primary-only through explicit human signoff
- `CTR-E09-F06-T02` Arbitration and severity-based veto for disputed findings
- `CTR-E13-F01-T01` ADR: Temporal Cloud or self-hosted
- `CTR-E13-F01-T02` Temporal namespaces and worker topology (orchestrator, agents, publisher queues)
- `CTR-E13-F01-T03` Spike: Postgres-backed durable-workflow fallback
- `CTR-E13-F02-T01` Migrations: WorkflowTemplate, WorkflowVersion, WorkflowStage
- `CTR-E13-F02-T02` Workflow YAML/JSON schema for the §14 node types
- `CTR-E13-F02-T03` Generic DAG interpreter workflow with per-run version pinning
- `CTR-E13-F02-T04` Node implementations: trigger, routing, shared scanner, specialist agent, model turn, context transform, parallel branch
- `CTR-E13-F02-T05` Gate nodes: consensus, arbitrator, budget, human; publisher, re-review and finish
- `CTR-E13-F02-T06` Migrate the M1 runner onto the interpreter
- `CTR-E13-F03-T01` Fresh, continued and findings-only context builders
- `CTR-E13-F03-T02` Parallel independent, sequential handoff and adversarial patterns
- `CTR-E13-F03-T03` Immutable context snapshots with content hash and lineage
- `CTR-E13-F04-T01` Preset: Fast (router → small targeted review)
- `CTR-E13-F04-T02` Preset: Balanced (standard → conditional verification)
- `CTR-E13-F04-T03` Preset: Deep (deep → verifier → reconciliation)
- `CTR-E13-F04-T04` Preset: Independent dual (deep ∥ verifier (different vendors) → consensus)
- `CTR-E13-F04-T05` Preset: Triple consensus (three independent approved vendors → gate)
- `CTR-E13-F04-T06` Preset: Adversarial (primary → challenger → arbiter)
- `CTR-E13-F04-T07` Preset: Security intensive (Semgrep/CodeQL evidence → ThreatSentinel (deep → verifier))
- `CTR-E13-F04-T08` Preset: Architecture + roadmap (ArchGuard + SpecTrace + project evidence)
- `CTR-E13-F04-T09` Preset: Incremental (previous findings → changed-code verifier)
- `CTR-E13-F04-T10` Preset: Comprehensive (all applicable agents + evidence checks)
- `CTR-E13-F04-T11` Preset: Custom (tenant-approved DAG)
- `CTR-E13-F05-T01` Budget gate: stop optional turns at the cap and keep completed findings
- `CTR-E13-F05-T02` Human gate with signals and timeouts
- `CTR-E13-F05-T03` Bounded remediation loops (max_verification_cycles)
- `CTR-E18-F06-T01` Side-by-side independent findings, overlaps, disagreement reasons and verifier evidence
- `CTR-E18-F06-T02` Model comparison export

## CTR-REQ-046: Admin-approved model catalogs, fine-grained permissions and extensible provider adapters with capability verification.

- `CTR-E06-F02-T01` Adapter conformance suite: structured output, tool calls, streaming, errors, usage
- `CTR-E06-F02-T02` Schema-validated outputs: repair or reject, never publish unvalidated text
- `CTR-E06-F06-T01` Migrations: ProviderConnection, ModelRegistryEntry, ModelCapabilityProfile, AllowedModelPool, TierMapping
- `CTR-E06-F06-T02` Registry records per §9: identity, capabilities, constraints, health, prompt compatibility
- `CTR-E06-F06-T03` Health checks, effective priority and fallback lists
- `CTR-E06-F06-T04` GET /model-registry filtered by caller authorization
- `CTR-E06-F09-T01` OpenAI-compatible adapter (vLLM, SGLang, Ollama, llama.cpp, OpenRouter)
- `CTR-E06-F09-T02` Capability probe recorded to the registry
- `CTR-E17-F04-T01` Modes: locked, preset choice, model choice, agent customization, workflow builder, advanced
- `CTR-E17-F04-T02` Delegation tests per mode
- `CTR-E17-F06-T01` OPA/Rego evaluation for custom enterprise rules
- `CTR-E17-F06-T02` Policy-as-code examples and tests
- `CTR-E18-F10-T01` Model registry and tier-mapping administration
- `CTR-E18-F10-T02` Provider connection management and connection test

## CTR-REQ-047: Three inference sourcing patterns (managed, BYOK, self-hosted); subscription runtimes only where terms permit.

- `CTR-E06-F03-T01` Anthropic adapter through a Claude Console API key
- `CTR-E06-F03-T02` First provider passes conformance and is recorded in the registry
- `CTR-E06-F03-T03` Fixture recorder: record live responses for deterministic replay
- `CTR-E06-F05-T01` Connector guard: subscription-backed connectors require a recorded terms review
- `CTR-E06-F05-T02` Terms-review record template and the first records for launch providers
- `CTR-E06-F07-T01` Second-vendor adapter named by the launch-providers ADR
- `CTR-E06-F07-T02` Second vendor passes conformance
- `CTR-E06-F08-T01` Cloud routes for Anthropic models
- `CTR-E06-F08-T02` Cloud routes pass conformance
- `CTR-E06-F09-T01` OpenAI-compatible adapter (vLLM, SGLang, Ollama, llama.cpp, OpenRouter)
- `CTR-E06-F09-T02` Capability probe recorded to the registry
- `CTR-E06-F11-T01` POST /provider-connections/test with sanitized results
- `CTR-E06-F11-T02` BYOK keys as vault references, tenant-checked, never mounted into sandboxes

## CTR-REQ-048: Four optional billing modes: disabled, GitHub Marketplace, external hosted checkout and enterprise invoice.

- `CTR-E05-F05-T01` Migrations: UsageEvent, CostReservation, ReviewUnitQuote, CreditLedgerEntry
- `CTR-E05-F05-T02` Migrations: BillingAccount, BillingChannel, Subscription, Plan, Entitlement (effective-dated)
- `CTR-E18-F11-T01` Plan, entitlements, review units, usage ledger and manage links
- `CTR-E18-F11-T02` Usage export for billing admins
- `CTR-E20-F01-T01` BILLING_MODE=disabled with a test banner
- `CTR-E20-F01-T02` Seeded entitlements and fixtures: paid, free, trial, pending-change, cancelled
- `CTR-E20-F04-T01` Effective-dated entitlements and the plan catalog
- `CTR-E20-F04-T02` Entitlement gates at admission
- `CTR-E20-F05-T01` Enterprise grants with effective date, limits, approval trail and expiry
- `CTR-E20-F05-T02` Invoice mode (enterprise_invoice) bookkeeping
- `CTR-E22-F04-T01` Paid plans with monthly and annual prices (at most 10 plans)
- `CTR-E22-F04-T02` Migrate paid plans from Stripe to Marketplace without dual billing

## CTR-REQ-049: Strong security boundaries, authenticated publishing, evidence-based findings, auditability and an explicit incomplete status.

- `CTR-E05-F06-T01` Migrations: AgentManifest, AgentConfiguration, FusionGroup
- `CTR-E05-F06-T02` Migrations: AuditEvent (append-only) with actor, action, scope and SHA
- `CTR-E05-F06-T03` Migrations: EvalCorpus, EvalRun, EvalResult
- `CTR-E06-F02-T02` Schema-validated outputs: repair or reject, never publish unvalidated text
- `CTR-E07-F02-T01` Run state machine with execution status separate from decision (§6)
- `CTR-E07-F02-T02` Build the shared PR context once per run
- `CTR-E07-F02-T03` Inconclusive on failure: no pass without completed mandatory agents
- `CTR-E07-F02-T04` Agent runner for the M1 vertical slice (pre-Temporal)
- `CTR-E08-F05-T01` SARIF normalizer into EvidenceArtifact
- `CTR-E08-F05-T02` JUnit and coverage normalizers
- `CTR-E08-F05-T03` JSON normalizer for tool outputs
- `CTR-E08-F05-T04` Evidence store bound to the head SHA with per-tenant encryption
- `CTR-E16-F01-T01` action.yml with tool selection and tier inputs
- `CTR-E16-F01-T02` Release flow: semantic versions and a moving major tag
- `CTR-E16-F02-T01` Runner framework: tool registry and adapters inside customer CI
- `CTR-E16-F02-T02` Tier 1 adapters: tests, coverage, builds and type checks
- `CTR-E16-F02-T03` Tier 2 adapters against preview environments: Playwright, axe, ZAP, k6
- `CTR-E16-F03-T01` POST /evidence/uploads authenticated with an Actions OIDC token
- `CTR-E16-F03-T02` Bind uploads to installation, repository and head SHA; reject mismatches
- `CTR-E16-F03-T03` Action uploads normalized evidence (SARIF, JUnit, coverage, JSON)
- `CTR-E17-F07-T01` Audit log for configuration, model, connection, override, plan-write and billing changes
- `CTR-E17-F07-T02` Diagnostics: webhook deliveries and redeliveries, reviewer failures, secret-access attempts
- `CTR-E18-F12-T01` Audit and diagnostics surface
- `CTR-E18-F12-T02` Audit export

## CTR-REQ-050: Measurable review quality: an evaluation gate before changes merge and a noise budget on what reaches the pull request.

- `CTR-E09-F07-T01` Capture feedback signals: thread resolution, applied suggestions, reactions, dismissals, overrides
- `CTR-E09-F07-T02` Learned suppressions with expiry and audit
- `CTR-E09-F07-T03` /review dismiss <reason> recorded as feedback
- `CTR-E10-F04-T01` Noise budget: severity, confidence and evidence thresholds; 10 inline comments by default
- `CTR-E10-F04-T02` Never re-post a fingerprint on a later push
- `CTR-E11-F01-T01` Corpus format: PR snapshot plus expected findings and labels
- `CTR-E11-F01-T02` Mine reverted bug-fix PRs for the M1 disciplines
- `CTR-E11-F01-T03` Seeded vulnerabilities for each M1 discipline
- `CTR-E11-F01-T04` Clean PRs for false-positive measurement
- `CTR-E11-F03-T01` Smoke suite on every pull request to completetech-review
- `CTR-E11-F03-T02` Nightly full suite and pre-release run
- `CTR-E11-F03-T03` Regression gate for prompt, model, manifest and workflow changes
- `CTR-E11-F05-T01` Per-agent precision series from feedback signals
- `CTR-E11-F05-T02` Acceptance-drop alerts
- `CTR-E18-F08-T01` Per-agent precision and acceptance, comments per PR, false-block rate, evaluation trends
- `CTR-E18-F08-T02` Quality alerts surfaced in the dashboard

## CTR-REQ-051: Deterministic decisions: policy computes blocking and readiness from findings with evidence levels.

- `CTR-E09-F03-T01` Agent decision as a policy function of findings and mandatory-tool status
- `CTR-E09-F03-T02` Blocking threshold: model_inferred findings cannot block by default

## CTR-REQ-052: Approval-gated planning: the Tech Writer writes to GitHub only after write-access approval and reads back everything.

- `CTR-E05-F04-T01` Migrations: PlanningSession, InterviewRound, Question, Answer, SpecialistEngagement
- `CTR-E05-F04-T02` Migrations: ScopeDraft, Requirement, Recommendation, VerifierCheck
- `CTR-E05-F04-T03` Migrations: PlanningManifest, PlanItem, PlanApproval, PlanWriteReceipt
- `CTR-E11-F06-T01` Scoping corpus: recorded interviews with known answers
- `CTR-E11-F06-T02` Metrics: contradictions caught, requirement coverage, rounds to complete scope
- `CTR-E18-F13-T01` Planning session view: rounds, answers, specialists, register, drafts, verifier result, approval and receipt
- `CTR-E18-F13-T02` Full scope document and Markdown download
- `CTR-E19-F01-T01` 'Scope a project' issue-form template for customer repositories
- `CTR-E19-F01-T02` Session start: restate the idea, engaged specialists, session key and round limit
- `CTR-E19-F01-T03` Sweep open planning sessions
- `CTR-E19-F09-T01` Approval gate: nothing beyond comments until approval
- `CTR-E19-F09-T02` Approval bound to the draft version; later drafts need new approval; rejections audited
- `CTR-E19-F14-T01` GET /planning-sessions/{id} and /scope with Markdown download
- `CTR-E19-F14-T02` POST /planning-sessions/{id}/approve (audited)

## CTR-REQ-053: Decide the launch market (default: security-sensitive and regulated engineering teams).

- `CTR-E01-F05-T02` ADR: launch market

## CTR-REQ-054: Decide the launch providers for managed inference (default: two vendors plus one open-weights path).

- `CTR-E01-F05-T03` ADR: launch providers for platform-managed inference

## CTR-REQ-055: Decide whether APPROVE ships in v1 (default: no; COMMENT plus a required aggregate check).

- `CTR-E01-F05-T04` ADR: APPROVE capability in v1

## CTR-REQ-056: Confirm the product and organization name (default: CompleteTech Review, CompleteTech-Review).

- `CTR-E01-F05-T05` ADR: product and organization name

## CTR-REQ-057: Confirm Tech Writer delivery (default: M4, as an optional separate planner app).

- `CTR-E01-F05-T06` ADR: Tech Writer delivery

## CTR-REQ-058: Decide Tech Writer pricing (default: fixed planning-unit quote per session).

- `CTR-E01-F05-T07` ADR: Tech Writer pricing
- `CTR-E14-F07-T01` Planning-unit quote per Tech Writer session
- `CTR-E14-F07-T02` Reserve at session start and settle at the receipt

## CTR-OPS-001: Program governance: charter, glossary, register, ADRs, Definition of Ready and Done.

- `CTR-E01-F01-T01` Commit 01 Charter under docs/governance/
- `CTR-E01-F01-T02` Commit 02 Glossary
- `CTR-E01-F01-T03` Commit 03 Register of sources of truth (levels 1 and 2)
- `CTR-E01-F01-T04` Import spec v1.2 and figures 00, 05 and 08-16 into docs/ with change control
- `CTR-E01-F05-T01` ADR template and process under docs/adr/
- `CTR-E01-F05-T02` ADR: launch market
- `CTR-E01-F05-T03` ADR: launch providers for platform-managed inference
- `CTR-E01-F05-T04` ADR: APPROVE capability in v1
- `CTR-E01-F05-T05` ADR: product and organization name
- `CTR-E01-F05-T06` ADR: Tech Writer delivery
- `CTR-E01-F05-T07` ADR: Tech Writer pricing
- `CTR-E01-F06-T01` Issue forms for feature, task, bug, spike and ADR
- `CTR-E01-F06-T02` Pull request template with ctr-key and acceptance checklist
- `CTR-E01-F06-T03` Definition of Ready and Definition of Done
- `CTR-E01-F06-T04` CODEOWNERS and branch rules that require independent review

## CTR-OPS-002: Planning-system integrity: approved manifest, taxonomy, views, reconciler and milestone gates.

- `CTR-E01-F02-T01` Labels created per the taxonomy and read back
- `CTR-E01-F02-T02` Issue types ensured, or the label fallback recorded
- `CTR-E01-F02-T03` Milestones M0-M7 created with deliverables and exit gates
- `CTR-E01-F02-T04` Project fields and options created and read back
- `CTR-E01-F02-T05` Stage V1 views created, or manual steps recorded
- `CTR-E01-F03-T01` Commit planning/manifest.yaml (approved version) through a pull request
- `CTR-E01-F03-T02` Commit planning/views.yaml (view registry)
- `CTR-E01-F03-T03` Commit the requirements register and coverage matrix
- `CTR-E01-F03-T04` Manifest change control: approvals bind to a manifest version
- `CTR-E01-F03-T05` Interim readiness sync until the planning reconciler ships
- `CTR-E01-F04-T01` Register the planning reconciler GitHub App with its own identity
- `CTR-E01-F04-T02` Receiver: verify X-Hub-Signature-256, deduplicate deliveries, queue with idempotency keys
- `CTR-E01-F04-T03` Re-read authoritative state through REST and GraphQL before every decision
- `CTR-E01-F04-T04` Permitted writes only: manifest-backed, completetech-review and the unified Project
- `CTR-E01-F04-T05` Readiness and status sync when blockers change
- `CTR-E01-F04-T06` Drift detection with triage:reconcile (Figure 09)
- `CTR-E01-F04-T07` Narrow, authorized repair with read-back
- `CTR-E01-F07-T01` Create V2 views: Decomposition QA, Taxonomy Audit, Agent Groups, Risk & Compliance
- `CTR-E01-F07-T02` Create V2 views: Cross-Area Handoffs, Ownerless Work, Evaluation Gate
- `CTR-E01-F07-T03` Create the Roadmap view once Start and Target dates are decided
- `CTR-E01-F08-T01` M0 exit gate: mocked review end to end on a sandbox repository, traced to the head SHA
- `CTR-E01-F08-T02` M1 exit gate: accurate inline suggestions on the platform's own PRs; baseline precision and cost per PR recorded
- `CTR-E01-F08-T03` M2 exit gate: two real providers plus mock pass conformance tests; independence rule enforced
- `CTR-E01-F08-T04` M3 exit gate: all 30 agents pass manifest conformance and a per-agent evaluation floor
- `CTR-E01-F08-T05` M4 exit gate: organization policy cannot be bypassed; Tech Writer writes only after approval and reads back
- `CTR-E01-F08-T06` M5 exit gate: no double charge; cancel, upgrade, refund and retry tests pass
- `CTR-E01-F08-T07` M6 exit gate: SLO and security acceptance gates met
- `CTR-E01-F08-T08` M7 exit gate: listing approved; purchase flow verified with stubbed endpoints and live events

## CTR-OPS-003: Developer platform: monorepo, CI, environments, migrations and releases.

- `CTR-E02-F01-T01` Scaffold the monorepo with pnpm workspaces and Turborepo
- `CTR-E02-F01-T02` Enforce package boundaries with dependency-cruiser
- `CTR-E02-F01-T03` TypeScript, ESLint and Prettier baseline
- `CTR-E02-F01-T04` Local development stack: Postgres, Temporal dev server, object storage
- `CTR-E02-F02-T01` CI workflow: install, lint, typecheck and unit tests with Turborepo cache
- `CTR-E02-F02-T02` Evaluation smoke slot wired to completetech-review-evals
- `CTR-E02-F02-T03` Required checks and branch ruleset on main
- `CTR-E02-F02-T04` Manifest validation job for planning/
- `CTR-E02-F03-T01` ADR: hosting platform and infrastructure-as-code tool
- `CTR-E02-F03-T02` Provision dev and staging from infrastructure-as-code
- `CTR-E02-F03-T03` Secrets as vault references; no secrets in code or env files
- `CTR-E02-F03-T04` Separate sandbox host pool capable of microVM or gVisor isolation
- `CTR-E02-F05-T01` Scaffold completetech-review-action
- `CTR-E02-F05-T02` Scaffold completetech-review-evals
- `CTR-E02-F05-T03` Least-privilege cross-repository access for CI
- `CTR-E02-F06-T01` Versioning and changelogs with Changesets
- `CTR-E02-F06-T02` Container images with provenance attestations and SBOMs
- `CTR-E02-F06-T03` Deploy pipeline to dev and staging with manual promotion
- `CTR-E05-F08-T01` Migration framework with versioned, reversible migrations in CI
- `CTR-E05-F08-T02` SQLite single-user development mode

## CTR-OPS-004: Supply-chain hygiene on CompleteTech's own repositories.

- `CTR-E02-F04-T01` Enable CodeQL code scanning
- `CTR-E02-F04-T02` Dependabot version and security updates
- `CTR-E02-F04-T03` Pin actions by SHA; actionlint and zizmor in CI
- `CTR-E02-F04-T04` Secret scanning with push protection on all three repositories

## CTR-OPS-005: Customer documentation and support readiness.

- `CTR-E16-F05-T01` Action README and example workflows per ecosystem
- `CTR-E16-F05-T02` Security guidance: permissions, secrets and pull_request_target cautions
- `CTR-E22-F08-T01` Docs site: install, configuration reference, agent catalog, Tech Writer guide
- `CTR-E22-F08-T02` Support and contact channels; status page

## CTR-OPS-006: Legal and privacy readiness: privacy notice, DPA and provider-terms records.

- `CTR-E05-F10-T01` Configurable retention: delete raw code and prompts after N days
- `CTR-E05-F10-T02` Tenant data export and deletion procedures
- `CTR-E05-F10-T03` Delete private data within 30 days of a cancelled Marketplace trial
- `CTR-E21-F08-T01` Privacy notice
- `CTR-E21-F08-T02` Data Processing Agreement
- `CTR-E21-F08-T03` Retention and deletion verified end to end
- `CTR-E21-F09-T01` Provider-terms records: training, retention (including zero-retention) and region
- `CTR-E21-F09-T02` Terms re-check before commercial launch

## Specialist agents (30)

- `CTR-E12-F02` E12-F02 · Agent 10 ThreatSentinel: security and threat modeling (vertical slice) (C Security & privacy)
- `CTR-E12-F03` E12-F03 · Agent 21 SupplyShield: dependency and supply-chain management (vertical slice) (E Delivery & ops)
- `CTR-E12-F04` E12-F04 · Agent 18 PipelineGuard: DevOps, CI/CD and deployment (vertical slice) (E Delivery & ops)
- `CTR-E12-F05` E12-F05 · Agent 16 TestPilot: testing and quality assurance (vertical slice) (D Performance & QA)
- `CTR-E12-F06` E12-F06 · Agent 30 ShipReady: final integration and production readiness (vertical slice) (F Governance & final)
- `CTR-E15-F01` E15-F01 · Agent 01 SpecTrace: product requirements and business logic (A Product & frontend)
- `CTR-E15-F02` E15-F02 · Agent 02 ArchGuard: software architecture and system design (A Product & frontend)
- `CTR-E15-F03` E15-F03 · Agent 03 CleanCode: code quality and maintainability (A Product & frontend)
- `CTR-E15-F04` E15-F04 · Agent 04 VisualGuard: UI and visual design (A Product & frontend)
- `CTR-E15-F05` E15-F05 · Agent 05 JourneyWise: UX and usability (A Product & frontend)
- `CTR-E15-F06` E15-F06 · Agent 06 AccessFirst: accessibility (A Product & frontend)
- `CTR-E15-F07` E15-F07 · Agent 07 FrontendForge: frontend engineering (A Product & frontend)
- `CTR-E15-F08` E15-F08 · Agent 08 APIShield: backend engineering and API design (B Backend & data)
- `CTR-E15-F09` E15-F09 · Agent 09 DataGuard: database design and data integrity (B Backend & data)
- `CTR-E15-F10` E15-F10 · Agent 11 TrustKeeper: authentication, authorization and privacy (C Security & privacy)
- `CTR-E15-F11` E15-F11 · Agent 12 PerfLens: performance and resource optimization (D Performance & QA)
- `CTR-E15-F12` E15-F12 · Agent 13 ScaleArchitect: scalability and distributed systems (D Performance & QA)
- `CTR-E15-F13` E15-F13 · Agent 14 ResilienceGuard: reliability, resilience and error handling (D Performance & QA)
- `CTR-E15-F14` E15-F14 · Agent 15 RaceWatch: concurrency and asynchronous processing (D Performance & QA)
- `CTR-E15-F15` E15-F15 · Agent 17 PlatformScout: compatibility and cross-platform support (D Performance & QA)
- `CTR-E15-F16` E15-F16 · Agent 19 InfraSentry: infrastructure and configuration management (E Delivery & ops)
- `CTR-E15-F17` E15-F17 · Agent 20 SignalWatch: observability, logging and monitoring (E Delivery & ops)
- `CTR-E15-F18` E15-F18 · Agent 22 DataSteward: data management and governance (E Delivery & ops)
- `CTR-E15-F19` E15-F19 · Agent 23 DocSmith: documentation and developer experience (E Delivery & ops)
- `CTR-E15-F20` E15-F20 · Agent 24 LocaleGuard: internationalization and localization (F Governance & final)
- `CTR-E15-F21` E15-F21 · Agent 25 PolicyAudit: compliance, licensing and standards (F Governance & final)
- `CTR-E15-F22` E15-F22 · Agent 26 ModelGuard: AI/ML integration and safety (F Governance & final)
- `CTR-E15-F23` E15-F23 · Agent 27 CostWise: cost efficiency and operational sustainability (F Governance & final)
- `CTR-E15-F24` E15-F24 · Agent 28 ReleaseGuard: release management and backward compatibility (F Governance & final)
- `CTR-E15-F25` E15-F25 · Agent 29 RecoveryGuard: disaster recovery and business continuity (F Governance & final)

## Dashboard surfaces (§19)

- `CTR-E18-F01` E18-F01 · Dashboard foundation: designs, shell, tokens and API
- `CTR-E18-F02` E18-F02 · Organization overview
- `CTR-E18-F03` E18-F03 · Repository policy
- `CTR-E18-F04` E18-F04 · Pull request review view with the workflow graph
- `CTR-E18-F05` E18-F05 · Agent status cards
- `CTR-E18-F06` E18-F06 · Model comparison
- `CTR-E18-F07` E18-F07 · Finding detail
- `CTR-E18-F08` E18-F08 · Review quality
- `CTR-E18-F09` E18-F09 · Validated YAML/JSON workflow editor with policy linter
- `CTR-E18-F10` E18-F10 · Model and provider admin
- `CTR-E18-F11` E18-F11 · Billing and usage
- `CTR-E18-F12` E18-F12 · Audit and diagnostics
- `CTR-E18-F13` E18-F13 · Planning session
- `CTR-E18-F14` E18-F14 · Accessibility to WCAG 2.2 AA
- `CTR-E18-F15` E18-F15 · Drag-and-drop workflow builder

