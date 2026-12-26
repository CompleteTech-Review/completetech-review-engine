# Routing floor v1

<!-- ctr-key: CTR-E07-F05-T01 -->

The [posted acceptance for #350](https://github.com/CompleteTech-Review/completetech-review-engine/issues/350#issuecomment-6976798469)
covers a versioned replacement table and a deterministic lower bound on required
specialists. The historical Product Spec v1.2 §7 table and figures are unavailable.
This component derives its mapping from the
[replacement engineering contract](../spec/replacement-contract-v1.md),
the [`ctr-areas-v1` taxonomy](changed-areas.md) and the
[specialist catalog](../../packages/core/src/agent-catalog.ts). Acceptance applies
to this replacement mapping. The original source import remains tracked in
[#236](https://github.com/CompleteTech-Review/completetech-review-engine/issues/236).

## Replacement mapping

[`ctr-routing-floor-v1`](../../packages/core/src/routing-floor-table.ts) matches
each taxonomy area to the catalog disciplines that most directly fit the path
signals for that area. Only the combined authentication and security area needs
two disciplines to cover its stated scope.

| Changed area     | Catalog keys                      | Rationale                                           |
| ---------------- | --------------------------------- | --------------------------------------------------- |
| `ai-ml`          | `model-guard`                     | Prompts, model integration and evaluation           |
| `api`            | `api-shield`                      | API design and contracts                            |
| `auth-security`  | `threat-sentinel`, `trust-keeper` | Trust boundaries, identity and permissions          |
| `ci-cd`          | `pipeline-guard`                  | Workflows and deployment steps                      |
| `configuration`  | `infra-sentry`                    | Configuration management                            |
| `database`       | `data-guard`                      | Schemas, constraints and data integrity             |
| `dependencies`   | `supply-shield`                   | Dependency provenance and supply-chain review       |
| `documentation`  | `doc-smith`                       | Documentation, examples and contributor guidance    |
| `frontend`       | `frontend-forge`                  | UI implementation and rendering                     |
| `general`        | `clean-code`                      | Broad maintainability review for unclassified paths |
| `infrastructure` | `infra-sentry`                    | Infrastructure as code                              |
| `localization`   | `locale-guard`                    | Localization, formatting and translations           |
| `observability`  | `signal-watch`                    | Metrics, logging and monitoring                     |
| `source`         | `clean-code`                      | Readability and maintainability                     |
| `tests`          | `test-pilot`                      | Regression protection and coverage                  |

The validator requires the exact table and taxonomy versions and a nonempty row
of unique catalog keys for every area. A change to the mapping requires a new
table version and its own rationale. A path may contribute more than one area.

## Evaluation

[`evaluateRoutingFloor`](../../packages/core/src/routing-floor.ts) takes the
existing changed-area record, labels and risk, configured
[`mandatory_when` conditions](mandatory-when.md) and the effective policy's
mandatory specialist keys. The condition evaluator uses paths from the same
classification record. The result contains the table version and a sorted,
deduplicated union of every area selection, mandatory condition verdict and
effective policy key. Keys outside the static catalog are retained when named by
effective policy or a matching condition. Executable manifest resolution is a
separate step. The existing docs-only default applies to condition verdicts.
Independent table selections and policy requirements still enter the union.

## Dependency bot floor

For #355, `evaluateRoutingFloor` optionally accepts `dependencyBot` facts from a
trusted admission boundary. On GitHub.com only, the exact GitHub user ID, login
and account type identify Dependabot (`49699333`, `dependabot[bot]`, `Bot`) or
Renovate (`29139614`, `renovate[bot]`, `Bot`). Names, branch names, labels and
PR text do not identify bots. Unknown identities and absent facts use the normal
area table. These identities cover the GitHub-hosted bots, not self-hosted
Renovate or accounts on GitHub Enterprise Server.

For either recognized author, `release-guard` and `supply-shield` replace the
area-table selection. Matching mandatory conditions and every effective policy
key are still unioned; they can require more specialists. A full review selects
the normal area table when a request contains the exact `/review full` command,
the command actor's GitHub user ID, live `write`, `maintain` or `admin` repository
permission, and the same repository ID, pull request number and head SHA as the routed scope. A missing, malformed, unauthorized or
stale request cannot select the normal table. Full routing still retains all
matching conditions and effective policy requirements.

The function is pure and cannot authenticate its input. Its caller must obtain
the PR author from authenticated GitHub metadata, independently resolve the live
command actor's repository permission, bind that request to the exact pull request and current head,
and supply the effective policy from trusted base-branch configuration. Never
populate these facts from PR text or an untrusted API request. Command recognition
alone grants no permission. The existing runtime has no production consumer of
this floor, so this component does not establish webhook integration, live
permission checks, command handling, or execution of reviews.

For example, Markdown formatting changes to `README.md` and
`docs/locales/formatting.md` contribute both documentation and localization.
If the handbook editor condition matches and the effective policy requires
`house-style`, the sorted floor is `doc-smith`, `handbook-editor`, `house-style`
and `locale-guard`.

The core module is a pure operation over supplied data. Runtime wiring, policy provenance, generated and vendored file filtering (#349),
and every-run decision presentation and persistence (#352) remain separate work.
The [additive routing operation](additive-router.md) applies proposals to this same
floor while preserving dependency-bot restrictions.

## Linked-issue specialists

The trusted admission caller may supply `reviewScope` (repository ID, pull number
and head SHA) and a `linkedIssueObservation` with its own scope and `issues` array.
Each issue has a positive `issueNumber` and `specialistIds`, containing eligible
canonical specialist keys already resolved by inventory. The caller is responsible
for establishing the PR's linked issues and resolving their Project fields; this
module does not read GitHub, interpret issue text, resolve identifiers or determine
eligibility. Both scopes must match exactly or evaluation rejects the input. The
caller must obtain these facts from trusted sources and refresh them for a new head.

The opt-in router stage requires the admitted GitHub `repositoryId` and
`pullNumber` in its trusted binding even without linked issues. Admission must
obtain them from the run or snapshot and establish that the binding belongs to
the run. Before reading receipts, the stage checks both identifiers and the run
head against `reviewScope` and `dependencyBot.scope` whenever supplied.

For the command scope (`dependencyBot.request.scope`), the stage checks only
the head against the run before passing the request to the floor. A different
head stops routing before receipt access. For a recognized bot, a `/review full`
command from another repository or pull request at the same head cannot enable
full mode. The stage can still read receipts and invoke the model under
restricted routing.

The floor unions all supplied specialist IDs with the existing selections, sorted
and deduplicated. Duplicate entries and specialists shared by issues appear once.
Omitting the observation or supplying no specialists preserves the existing floor;
removing a linked specialist never removes an area, condition or policy requirement.
The dependency-bot authorization and mode decision are unchanged, and linked
specialists are additive even in restricted mode. This is an offline routing boundary;
production admission integration and live Project field reads remain future work.
