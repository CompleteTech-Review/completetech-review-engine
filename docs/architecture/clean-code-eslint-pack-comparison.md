# CleanCode ESLint tool-pack comparison

The offline integration test in
`packages/evidence/test/clean-code-eslint-pack-comparison.test.ts` connects two
`runToolPackReport` handoffs (base and head) to `compareEslintCleanCodeDelta`
through the runner's ingestion callback.

Each handoff uses a synthetic `eslint-json` executor with a pinned ESLint
version (`10.15.0`), a distinct admitted snapshot and artifact binding, and its
own trusted absolute checkout root (`/work/base-checkout` and
`/work/head-checkout`). Configuration references are chosen through
`selectToolConfigSource` before invoking the runner, and the ingestion callback
forwards the received `report.bytes`, `provenance` (Tier 0, `static_tool`), and
`report.options.repositoryRoot` directly into `compareEslintCleanCodeDelta`.

## Scenarios verified offline

- **Moved existing vs. new diagnostic:** A diagnostic moved from base line 10 to
  head line 11 with explicit line correspondence remains in `existing`. A new
  rule on a changed line (line 12) is reported once in `newlyObserved`. Both
  forwarded handoffs carry Tier 0 provenance (`{ toolName: 'eslint', toolVersion: '10.15.0', tier: 0 }`).
- **Snapshot binding separation:** The base and head tool-pack receipts and
  ingestion bindings retain distinct `snapshotId`, `reviewRunId`, `artifactId`,
  and `headSha` values.
- **Absent line correspondence:** When `lineCorrespondence` is empty, shifted
  diagnostics on both sides stay in `uncertain` with `reason: 'unmapped_line'`
  instead of being guessed as existing or newly observed.
- **Configuration mismatch:** When base and head resolve to different
  configuration references, `compareEslintCleanCodeDelta` returns
  `{ status: 'unavailable', reason: 'configuration_mismatch' }`.
- **Fork configuration isolation:** When `baseRepositoryId` and
  `headRepositoryId` differ, `selectToolConfigSource` ignores any
  repository-supplied reference and retains the trusted platform configuration
  reference for both runner calls and comparison. When the platform reference is
  absent on a fork, comparison returns `platform_config_unavailable`.
- **Invalid pack selection:** Mismatched tool versions, unsupported tool IDs
  for `eslint-json`, and malformed configuration references throw
  `ToolPackRunnerError` (`invalid`) before either executor or ingestion runs.

## Trust assumptions and open limits

This test verifies offline wiring between existing helpers only. It does not
execute ESLint, install plugins, add an ingestion format, or establish sandbox
readiness.

- The caller must establish snapshot admission, canonical GitHub repository
  IDs, authorized configuration references, and that base and head reports and
  `changedFiles` belong to their intended snapshots.
- The executor must resolve opaque `configurationRef` identifiers from trusted
  policy, enforce isolation and byte limits, and supply the true absolute
  checkout path as `repositoryRoot` independently of report contents.
- `runToolPackReport` forwards `configurationRef` and `toolPack` metadata to
  ingestion, but does not itself call `selectToolConfigSource` or prove that a
  real tool produced the report bytes.
- `compareEslintCleanCodeDelta` treats the forwarded bytes, provenance, and
  explicit `{ path, beforeLine, afterLine }` correspondence as caller-supplied
  inputs and normalizes them with `origin: 'caller_claimed'`.
- Real Tier 0 sandbox execution, pinned ESLint installation, trusted
  configuration registry integration, and live end-to-end verification remain
  open outside this offline test (related to `#485` and `#373`).
