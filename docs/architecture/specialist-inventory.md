# Replacement V1 specialist inventory

Refs #790, #419 and #236; CTR-REQ-002, CTR-REQ-024 and CTR-REQ-043.

The [inventory](../../schemas/specialists) contains **30 versioned replacement
V1 specialist declarations**, one for each canonical `AGENT_CATALOG` entry.
The #790 conformance harness checks every declaration. A trusted operator can
[register the complete inventory](../operations/register-specialists.md). The
[replacement engineering contract](../spec/replacement-contract-v1.md) permits
explicit engineering decisions from available requirements and issue acceptance;
Product Spec §6 and §6A are unavailable. These files do not establish coverage
of the original sections, policy approval, or completion of #236.
The [V1 field contract](agent-manifest-contract.md)
explains the schema and its limits.

## Derivation and engineering choices

The identities and discipline keys come from `packages/core/src/agent-catalog.ts`.
The scope text is derived from each specialist's review-rubric task, except
ShipReady, whose deterministic policy role comes from #434 and #897. Evidence
identifiers are normalized from each manifest task's baseline and enhanced
acceptance criteria, and #605 for ShipReady. The linked issue acceptance is
planning evidence, not the missing original table. A prior SupplyShield draft
(`origin/dot/424-supplyshield-example`) was consulted as an illustrative source;
its sample paths, placeholder references, budget and tier assumptions do not
constitute approval. The initial inventory was `0.1.0`. Version `0.2.0` introduces
changed-area selection and registration as a complete set. The schema stays
at V1 and existing registry rows remain intact.

Applicability uses universal `**/*` paths and unrestricted languages. For 26
disciplines, `changeSignals` contains OR alternatives from the replacement
`ctr-areas-v1` taxonomy, plus `general`; SpecTrace, ThreatSentinel, TestPilot and
ShipReady remain unrestricted because their scope crosses all change areas.
The selector described below treats these as optional candidates, never as a
routing floor. Empty tier 2 arrays mean no declared preview/specialist-tool
source, not that no enhanced evidence exists. The enhanced evidence named by each
task is assigned tier 1 as customer-CI evidence; ShipReady's deployment health API
is assigned tier 2 as a runtime source. The schema itself does not verify tier
placement or identify an actual observation. A tool or evidence-source name does
not grant permissions, pin a tool version, run a tool, or establish an evidence
level.

The per-specialist severity rule IDs are candidate finding categories derived
from the named rubric scope and actionable outputs. Their uniform `medium` values
are provisional engineering data, not approved severity or blocking policy. ShipReady
uses an empty severity map because readiness is computed by policy rather than
classified as a model finding; incomplete required work cannot become passing.
`budgetWeight: 1` and the common 4-turn, 100,000 input-token, 8,000 output-token,
120,000-ms ceilings are bounded initial values, not entitlements or policy
approval; tighter tenant and runtime limits must prevail. Fusion is disabled for
DataGuard, ThreatSentinel and TrustKeeper as the tasks require dedicated calls,
and for deterministic ShipReady. The other entries declare eligibility only: the
issues restrict fusion to low-risk changes when not mandatory, a condition V1's
boolean cannot express. The [eligibility check](specialist-eligibility.md)
enforces that restriction and requires per-agent attribution. A caller must
provide trusted inputs and apply the result. ShipReady's scope is deterministic. A narrative
must explain the policy result and cannot override it.

## Discipline triggers and V1 applicability limits

The V1 contract intersects populated dimensions and treats signals within a
dimension as alternatives. To avoid excluding a language or repository layout,
only the changed-area dimension is narrowed. The task-specific examples below
explain the reasoning, not an exhaustive classifier: authorization, for example,
can change in ordinary application code. Source is therefore among TrustKeeper's
signals, while unrecognized files select every candidate through `general`.

`selectSpecialistCandidates` in `@ctr/core` classifies trusted, complete changed
paths using `ctr-areas-v1` and returns a sorted, deduplicated list of optional
candidate keys. A matching signal, including any matching area of a multi-area
file, selects a declaration. Empty, missing, invalid or unclassified paths select
all candidates. Unknown signal values and declarations with unsupported path or
language dimensions also select broadly. The selector consumes validated,
trusted registry declarations; it does not resolve registry references. For
example, a CSS change selects VisualGuard, a dependency manifest selects
SupplyShield, and a prompt file selects ModelGuard. A prompt-only change need
not select VisualGuard, while an unknown file selects it as a fallback.

This path classifier is heuristic: an apparently recognized file can still
contain a concern outside its areas. Candidate absence is not evidence of
irrelevance. Callers must obtain the effective routing floor and mandatory
requirements independently and preserve them; they must also preserve the
separate dependency-bot restrictions. This function does not execute or modify
routing, prove coverage, or grant authorization. Callers must supply complete
trusted paths, including both sides of renames where relevant; diff collection,
metadata completeness and runtime integration remain separate work. The schema
only validates the glob string and does not establish its matching behavior.

| Discipline      | Examples of relevant change or review context                                   |
| --------------- | ------------------------------------------------------------------------------- |
| SpecTrace       | Requirements, acceptance criteria, feature files or business rules              |
| ArchGuard       | Module boundaries, imports, component interactions or architecture descriptions |
| CleanCode       | Code structure, duplication, complexity or maintainability                      |
| VisualGuard     | Layout, styles, components, visual tokens or visual regressions                 |
| JourneyWise     | User flows, UI states, navigation or analytics events                           |
| AccessFirst     | Semantics, ARIA, keyboard interaction, focus or accessible content              |
| FrontendForge   | Client components, framework configuration, state or frontend builds            |
| APIShield       | Server behavior, endpoints, API schemas or client contracts                     |
| DataGuard       | Database schema, migrations, queries or integrity constraints                   |
| ThreatSentinel  | Trust boundaries, secrets, exposed inputs or security-sensitive code            |
| TrustKeeper     | Identity, authorization, privacy, tenant isolation or policy                    |
| PerfLens        | Algorithms, data access, latency, resource use or benchmarks                    |
| ScaleArchitect  | Distributed workloads, queues, caching, autoscaling or capacity                 |
| ResilienceGuard | Retries, failure handling, dependencies or fault recovery                       |
| RaceWatch       | Shared state, locking, asynchronous tasks or concurrent execution               |
| TestPilot       | Changed behavior, tests, coverage or existing check results                     |
| PlatformScout   | Browser features, platform APIs, supported environments or build matrices       |
| PipelineGuard   | Workflows, build scripts, container builds or deployment procedures             |
| InfraSentry     | Infrastructure definitions, deployment configuration or cluster resources       |
| SignalWatch     | Logs, metrics, traces, dashboards or alert rules                                |
| SupplyShield    | Dependencies, lockfiles, build images, actions or provenance                    |
| DataSteward     | Data classification, retention, deletion, transformations or data quality       |
| DocSmith        | Documentation, examples, public interfaces or developer workflows               |
| LocaleGuard     | Translatable text, formatting, locale handling or right-to-left UI              |
| PolicyAudit     | Licenses, dependency attribution, standards or control mappings                 |
| ModelGuard      | Prompts, model integration, output schemas or AI safety controls                |
| CostWise        | Infrastructure resources, usage patterns, model tokens or cost controls         |
| ReleaseGuard    | Public APIs, versioning, release configuration or migration compatibility       |
| RecoveryGuard   | Backups, restore procedures, recovery objectives or continuity plans            |
| ShipReady       | Required checks, policy results, specialist coverage and incomplete work        |

Each declaration has a candidate-selection test and a registration and
read-back test on PostgreSQL 16. The evidence criterion on the first 29
names the unavailable §6A table. The listed issue descriptions support the
replacement evidence declarations. Original-table equivalence remains unverified.
ShipReady's baseline has the four sources explicitly listed in #434. All 30
still need executable reference resolution, activation and runtime evidence;
local registration and schema conformance alone do not establish those outcomes.
The 26 conditional-fusion criteria also need low-risk and non-mandatory checks
at execution, while DataGuard, ThreatSentinel and TrustKeeper require dedicated
calls. ShipReady is deterministic and dedicated. None of these declarations
proves that the runtime enforces these constraints or that a review occurred.

## Evidence prerequisites

On forks, CleanCode uses platform-controlled ESLint configuration (#483).
ModelGuard's enhanced promptfoo, DeepEval and garak results require authorized
customer keys (#574). If the keys are unavailable, those sources remain
unavailable. No key is part of a declaration. CostWise requires the platform
proxy for Infracost pricing and read-only access for cloud billing inputs (#578).
Source resolution and actual enforcement remain separate from registration.

## Inventory and unresolved evidence-source identifiers

Every identifier in the following table is a **planned, unresolved reference** in
this inventory, including names of tools that may exist elsewhere. A registry or
adapter must explicitly resolve and validate each one before use. The tier 0 and
1 columns follow the task descriptions; identifiers are not invocation recipes.

| #   | Specialist and manifest task                                                                                                                                       | Tier 0 declarations                                                                                         | Tier 1 declarations                                                                               | Tier 2 declarations     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------------------- |
| 1   | [SpecTrace](../../schemas/specialists/agent-spec-trace.v1.json) ([#802](https://github.com/CompleteTech-Review/completetech-review-engine/issues/802))             | `linked-issues`, `project-fields`, `gherkin-files`, `requirement-trace`                                     | `business-invariant-test-results`                                                                 | —                       |
| 2   | [ArchGuard](../../schemas/specialists/agent-arch-guard.v1.json) ([#479](https://github.com/CompleteTech-Review/completetech-review-engine/issues/479))             | `dependency-cruiser`, `madge`, `go-list`, `cargo-metadata`, `tree-sitter-import-graph`, `mermaid`           | `archunit`                                                                                        | —                       |
| 3   | [CleanCode](../../schemas/specialists/agent-clean-code.v1.json) ([#483](https://github.com/CompleteTech-Review/completetech-review-engine/issues/483))             | `ruff`, `eslint-platform-config`, `radon`, `jscpd`                                                          | `clippy`, `golangci-lint`, `sonarqube-import`, `sonarcloud-import`                                | —                       |
| 4   | [VisualGuard](../../schemas/specialists/agent-visual-guard.v1.json) ([#489](https://github.com/CompleteTech-Review/completetech-review-engine/issues/489))         | `stylelint`, `design-token-check`                                                                           | `storybook-playwright-screenshots`, `pixelmatch`, `chromatic`                                     | —                       |
| 5   | [JourneyWise](../../schemas/specialists/agent-journey-wise.v1.json) ([#493](https://github.com/CompleteTech-Review/completetech-review-engine/issues/493))         | `flow-ui-state-review`, `analytics-event-schema`                                                            | `playwright-journey`, `screenshot`, `trace`                                                       | —                       |
| 6   | [AccessFirst](../../schemas/specialists/agent-access-first.v1.json) ([#880](https://github.com/CompleteTech-Review/completetech-review-engine/issues/880))         | `static-semantics-aria-lint`, `wcag-rule-mapping`                                                           | `axe-core`, `pa11y`, `playwright-keyboard-focus`                                                  | —                       |
| 7   | [FrontendForge](../../schemas/specialists/agent-frontend-forge.v1.json) ([#503](https://github.com/CompleteTech-Review/completetech-review-engine/issues/503))     | `eslint-framework-plugins`                                                                                  | `typescript-compiler`, `vitest-testing-library`, `jest-testing-library`, `framework-build`        | —                       |
| 8   | [APIShield](../../schemas/specialists/agent-api-shield.v1.json) ([#507](https://github.com/CompleteTech-Review/completetech-review-engine/issues/507))             | `spectral`, `openapi-diff`                                                                                  | `schemathesis`, `pact`, `newman`                                                                  | —                       |
| 9   | [DataGuard](../../schemas/specialists/agent-data-guard.v1.json) ([#513](https://github.com/CompleteTech-Review/completetech-review-engine/issues/513))             | `sqlfluff`, `migration-diff`                                                                                | `temporary-database-migration`, `explain`, `pgtap`                                                | —                       |
| 10  | [ThreatSentinel](../../schemas/specialists/agent-threat-sentinel.v1.json) ([#420](https://github.com/CompleteTech-Review/completetech-review-engine/issues/420))   | `semgrep`, `gitleaks`, `threat-model-template`                                                              | `codeql`, `code-scanning-alerts`, `owasp-zap`                                                     | —                       |
| 11  | [TrustKeeper](../../schemas/specialists/agent-trust-keeper.v1.json) ([#517](https://github.com/CompleteTech-Review/completetech-review-engine/issues/517))         | `opa-rego`, `asvs-mapping`, `presidio-text`                                                                 | `oauth-oidc-harness`, `cross-tenant-api-tests`                                                    | —                       |
| 12  | [PerfLens](../../schemas/specialists/agent-perf-lens.v1.json) ([#813](https://github.com/CompleteTech-Review/completetech-review-engine/issues/813))               | `complexity-review`, `data-access-pattern-review`                                                           | `k6`, `lighthouse-ci`, `hyperfine`, `criterion-rs`, `jmh`, `profiler`                             | —                       |
| 13  | [ScaleArchitect](../../schemas/specialists/agent-scale-architect.v1.json) ([#526](https://github.com/CompleteTech-Review/completetech-review-engine/issues/526))   | `hpa-manifest-validation`, `queue-config-review`, `cache-config-review`                                     | `k6-stress`, `toxiproxy`, `broker-diagnostics`                                                    | —                       |
| 14  | [ResilienceGuard](../../schemas/specialists/agent-resilience-guard.v1.json) ([#530](https://github.com/CompleteTech-Review/completetech-review-engine/issues/530)) | `retry-policy-validator`, `error-taxonomy-validator`                                                        | `toxiproxy`, `chaos-mesh`, `litmus`, `fault-hook-tests`                                           | —                       |
| 15  | [RaceWatch](../../schemas/specialists/agent-race-watch.v1.json) ([#536](https://github.com/CompleteTech-Review/completetech-review-engine/issues/536))             | `shared-state-review`, `locking-review`                                                                     | `go-race-detector`, `thread-sanitizer`, `loom`, `jcstress`                                        | —                       |
| 16  | [TestPilot](../../schemas/specialists/agent-test-pilot.v1.json) ([#430](https://github.com/CompleteTech-Review/completetech-review-engine/issues/430))             | `changed-code-test-mapping`, `check-run-results`                                                            | `test-runs`, `coverage`, `hypothesis`, `fast-check`, `stryker`                                    | —                       |
| 17  | [PlatformScout](../../schemas/specialists/agent-platform-scout.v1.json) ([#540](https://github.com/CompleteTech-Review/completetech-review-engine/issues/540))     | `browserslist`, `caniuse-lite`                                                                              | `playwright-browser-projects`, `actions-matrix-builds`, `emulators`, `browserstack`, `sauce-labs` | —                       |
| 18  | [PipelineGuard](../../schemas/specialists/agent-pipeline-guard.v1.json) ([#876](https://github.com/CompleteTech-Review/completetech-review-engine/issues/876))     | `actionlint`, `zizmor`, `hadolint`, `actions-run-history`                                                   | `disposable-deployment-smoke-tests`                                                               | —                       |
| 19  | [InfraSentry](../../schemas/specialists/agent-infra-sentry.v1.json) ([#817](https://github.com/CompleteTech-Review/completetech-review-engine/issues/817))         | `tflint`, `checkov`, `trivy-config`, `kubeconform`, `helm-lint`, `helm-template`, `conftest`                | `terraform-validate`, `terraform-plan`, `opentofu-validate`, `opentofu-plan`                      | —                       |
| 20  | [SignalWatch](../../schemas/specialists/agent-signal-watch.v1.json) ([#550](https://github.com/CompleteTech-Review/completetech-review-engine/issues/550))         | `promtool`, `structured-log-schema-validation`                                                              | `telemetry-integration-tests`, `grafana-comparison`, `prometheus-comparison`                      | —                       |
| 21  | [SupplyShield](../../schemas/specialists/agent-supply-shield.v1.json) ([#424](https://github.com/CompleteTech-Review/completetech-review-engine/issues/424))       | `osv-scanner`, `dependency-review-api`, `trivy-filesystem`, `syft`                                          | `cosign-verification`, `built-image-scan`                                                         | —                       |
| 22  | [DataSteward](../../schemas/specialists/agent-data-steward.v1.json) ([#554](https://github.com/CompleteTech-Review/completetech-review-engine/issues/554))         | `data-classification-rules`, `retention-deletion-review`, `dbt-project-parser`                              | `great-expectations`, `pandera`, `dbt-tests`, `retention-harness`                                 | —                       |
| 23  | [DocSmith](../../schemas/specialists/agent-doc-smith.v1.json) ([#560](https://github.com/CompleteTech-Review/completetech-review-engine/issues/560))               | `vale`, `markdownlint`, `internal-link-check`                                                               | `external-link-check`, `typedoc-build`, `sphinx-build`, `example-tests`                           | —                       |
| 24  | [LocaleGuard](../../schemas/specialists/agent-locale-guard.v1.json) ([#564](https://github.com/CompleteTech-Review/completetech-review-engine/issues/564))         | `formatjs-validation`, `i18next-validation`, `icu-messageformat`, `cldr-data`, `hardcoded-string-detection` | `playwright-pseudolocalization`, `playwright-rtl-tests`                                           | —                       |
| 25  | [PolicyAudit](../../schemas/specialists/agent-policy-audit.v1.json) ([#883](https://github.com/CompleteTech-Review/completetech-review-engine/issues/883))         | `scancode`, `reuse`, `spdx-normalization`, `opa-control-mapping`                                            | `ci-sbom-report`, `ci-license-report`                                                             | —                       |
| 26  | [ModelGuard](../../schemas/specialists/agent-model-guard.v1.json) ([#574](https://github.com/CompleteTech-Review/completetech-review-engine/issues/574))           | `prompt-template-diff`, `output-schema-check`, `token-cost-estimate`                                        | `promptfoo`, `deepeval`, `garak`                                                                  | —                       |
| 27  | [CostWise](../../schemas/specialists/agent-cost-wise.v1.json) ([#578](https://github.com/CompleteTech-Review/completetech-review-engine/issues/578))               | `infracost-platform-proxy`, `model-token-cost-estimator`                                                    | `opencost`, `read-only-cloud-billing`, `resource-profiler`                                        | —                       |
| 28  | [ReleaseGuard](../../schemas/specialists/agent-release-guard.v1.json) ([#584](https://github.com/CompleteTech-Review/completetech-review-engine/issues/584))       | `oasdiff`, `buf-breaking`, `changesets-check`, `semantic-release-check`, `export-surface-diff`              | `cargo-semver-checks`, `migration-compatibility-tests`                                            | —                       |
| 29  | [RecoveryGuard](../../schemas/specialists/agent-recovery-guard.v1.json) ([#588](https://github.com/CompleteTech-Review/completetech-review-engine/issues/588))     | `restic-config-review`, `borg-config-review`, `pgbackrest-config-review`, `velero-config-review`            | `isolated-restore-drill`, `rpo-rto-measurements`                                                  | —                       |
| 30  | [ShipReady](../../schemas/specialists/agent-ship-ready.v1.json) ([#434](https://github.com/CompleteTech-Review/completetech-review-engine/issues/434))             | `checks-api`, `rulesets-api`, `findings-database`, `policy-engine`                                          | `artifact-provenance`                                                                             | `deployment-health-api` |

## Interview rubrics

Each specialist now has a [question bank](../../packages/core/src/interview-rubrics)
at the `K-interview-rubric@0.1.0` reference declared by its manifest. Use the
specialist key `K` to find its source file. Each bank describes when to engage
the specialist, the decisions to ask about, the consequences of those decisions
and the recommendations available to the Tech Writer during drafting.

The `@ctr/core/interview-rubrics` entry point exposes two operations.
`resolveInterviewRubric(manifest)` returns the frozen bank for a valid manifest
and a matching specialist key and rubric version. It returns `null` when it
cannot resolve that pairing. Resolve a trusted manifest through the
[registry](agent-manifest-registry.md) before using its rubric in a session.
Matching a reference supplies no authority to act on behalf of a user.

`renderInterviewRound(manifest, firstQuestionNumber)` prepares one round of
up to three questions. Choose the first free question number in the session.
The whole round must fit between 1 and 999. Each question has a reason to ask
it, a recommended option, an alternative marked Standard practice, an option
marked Caution and a Not sure response with a way to resolve the uncertainty.
Every option includes its reason. None is selected by default.

The returned `body` and `questions` belong together. The PostgreSQL integration
test registers every generated round with the [planner store](planner-interview.md)
and reads back the prompts, specialist IDs and exact option text. A real planner
must still choose applicable specialists, enforce the session round limit,
post the comment, verify the live identity and body, then seal the registration
with its current fence. The renderer performs no writes or provider calls.
Draft recommendations remain proposals until a person accepts them.

## Unresolved executable references and separate prerequisites

The `K-review-rubric@0.1.0` review rubrics remain unresolved.
The shared `specialist-review-preset@0.1.0`,
`specialist-review-workflow@0.1.0`, ShipReady's
`readiness-policy-workflow@0.1.0`, and output identifiers `specialist-finding` and
`readiness-summary` are also unresolved. Their presence is a declaration of
intended dependencies. Activation requires compatible versioned definitions
for all of them. Reject activation if any are missing.

The [registry and binding API](agent-manifest-registry.md) can pin a validated
version to a run. Separate work must integrate that API into execution,
resolve tools and artifacts, approve and enforce tenant/model/tool permissions,
isolate repository-controlled execution, enforce budgets and fusion restrictions,
normalize findings and evidence, and bind any CI or runtime evidence to the
reviewed head. Missing evidence must remain missing; model-inferred findings do
not block by default. Per-agent seeded defect and clean cases, measured precision
and recall, and approved evaluation floors are still required. Passing schema and
inventory checks supplies no evidence of those runtime, security, evaluation or
policy outcomes. ShipReady cannot make incomplete required work pass.
