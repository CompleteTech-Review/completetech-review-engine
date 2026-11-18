# Changed-area classification

<!-- ctr-key: CTR-E07-F04-T01 -->

Every changed file in a review run maps to one or more changed areas, and the
classification is recorded on the run. It is the intended input for routing
(CTR-E07-F05-T01), risk scoring (CTR-E07-F04-T02) and the large-PR policy; this
component does not implement those downstream stages.

## Derivation and limits

Product Spec v1.2 §7 routing rows are not in the repository. Under the
[replacement contract](../spec/replacement-contract-v1.md), the `ctr-areas-v1`
taxonomy is derived here, not reconstructed: one area for each review discipline
in the specialist catalog that a file path can reliably indicate, plus `general`.

| Area             | Indicated by (examples)                                            |
| ---------------- | ------------------------------------------------------------------ |
| `ai-ml`          | `prompts/`, `llm/`, `*.prompt`, notebooks                          |
| `api`            | `api/`, `routes/`, `handlers/`, `*.proto`, OpenAPI and GraphQL     |
| `auth-security`  | `auth/`, `security/`, `crypto/`, `*session*`, `*token*`, keys      |
| `ci-cd`          | `.github/workflows/`, GitLab, CircleCI, Jenkins, Renovate          |
| `configuration`  | YAML, TOML, INI, `.env`, `config/`, lint and TypeScript config     |
| `database`       | `*.sql`, `migrations/`, `db/`, Prisma                              |
| `dependencies`   | manifests and lockfiles for npm, pnpm, Python, Go, Rust, JVM, Ruby |
| `documentation`  | Markdown, reStructuredText, `docs/`, README, LICENSE, CHANGELOG    |
| `frontend`       | TSX/JSX/Vue/Svelte, CSS, HTML, `components/`, `pages/`             |
| `infrastructure` | Terraform, Dockerfile, Compose, Helm, Kubernetes, `infra/`         |
| `localization`   | `locales/`, `i18n/`, gettext and XLIFF files                       |
| `observability`  | `telemetry/`, `metrics/`, `logging/`, `*logger*`                   |
| `source`         | source-code extensions                                             |
| `tests`          | `test/`, `__tests__/`, `*.test.*`, `*.spec.*`, test runner config  |
| `general`        | fallback when no rule matches                                      |

The exact globs are `CHANGED_AREA_RULES` in `@ctr/core`. Rules are additive, not
first-match, and matching is case-insensitive, so the classifier errs toward more
areas (and more review), never fewer. A path that no rule matches is `general`, so
no file is left unclassified. Path rules cannot see file content; a policy that
needs content-based classification must add it explicitly. Generated, vendored and
lockfile routing remain CTR-E07-F04-T04. Changing any rule changes routing and
requires a new taxonomy version.

## Record

`classifyChangedAreas` normalizes, deduplicates and sorts paths and rejects empty,
absolute or `..` paths instead of dropping them. The record lists each file with
its sorted areas and an area-to-files index; the schema rejects a record whose
index or ordering disagrees with its files.

`openChangeAreaStore(database).record` reads the paths from the run's own commit
snapshot under the verified tenant, never from the caller. It requires retained
capture document/hash provenance: database constraints bind that document to the
snapshot fields and migration 0028 forbids updates to verified snapshots. Direct
classification of a legacy run without that provenance is refused as
`invalid_snapshot`, even when its file paths are well formed. No historical
capture provenance is invented or backfilled. This check uses stored admission
provenance; it does not perform another remote GitHub verification. A renamed or copied
file contributes both its new and previous path. Migration 0047 stores one row per
`(tenant_id, review_run_id)` with the exact source snapshot ID, taxonomy version,
canonical JSON and its SHA-256 digest, bound to the run's snapshot/head/tenant
tuple by foreign key, under forced RLS, and
immutable (update, delete and truncate are rejected). A retry returns the stored
record; a stored record whose digest differs from the snapshot's classification
or whose source snapshot differs is a conflict. A classified run cannot be
rebound to another snapshot even at the same head and tenant. If the association
changes after source selection but before classification insertion, the foreign
key rejects the stale insertion. This protection also applies to runs without a
configuration binding or workflow handoff. Both `record` and `read` copy request
identity and the cancellation signal synchronously before validation and database
work, so caller object reuse cannot relabel an in-flight operation.

The down migration permits only an empty table. Under the actual
table owner, it locks the table and temporarily removes FORCE RLS so retained rows
in every tenant are visible to the guard. Any retained row raises SQLSTATE 23514.
Run the inverse in one transaction: a refusal rolls back the temporary RLS change,
preserving both the classification history and FORCE RLS.

## Admission boundary

The supported worker snapshot-admission service calls `record` after the snapshot
and run commit, using its fixed verified tenant, the admitted run ID and the
captured request's expected head. Classification reads that run's own snapshot;
caller-supplied paths or tenant claims cannot replace it. The service returns its
existing admission receipt only after classification commits. Optional mock
execution starts after that return boundary. Missing runs, malformed paths,
conflicts, database failure and cancellation fail admission without handoff or
execution through this service.

Snapshot admission and classification use separate transactions. A failed second
transaction can leave a durable admitted run without a classification; this is
retained recovery state, not a completed admission or authorization to route it.
A retry of the same trusted repository and head recovers the existing run and
records the classification idempotently before returning. Cancellation after
classification commits may leave both records durable; retry returns that same
immutable record. The service does not enqueue work, implement specialist routing,
risk scoring or size policy, or prove production execution. Consumers that bypass
this service require their own admission gate before downstream execution.
