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

For example, Markdown formatting changes to `README.md` and
`docs/locales/formatting.md` contribute both documentation and localization.
If the handbook editor condition matches and the effective policy requires
`house-style`, the sorted floor is `doc-smith`, `handbook-editor`, `house-style`
and `locale-guard`.

The core module is a pure operation over supplied data. Runtime wiring, policy
provenance, generated and vendored file filtering (#349), model additions and
depth (#351), and every-run decision presentation and persistence (#352) remain
separate work.
