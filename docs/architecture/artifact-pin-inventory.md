# Evidence artifact pin inventory

This note inventories every production path that calls `EvidenceRuntime.ingest`
for #378. It distinguishes trusted tool version provenance (`provenance`) from
full encrypted pin metadata (`toolPack`) and records where pins are missing.

## Provenance vs. `toolPack` pins

`EvidenceRuntime.ingest` accepts two separate pieces of metadata:

- **`provenance` (`TrustedToolProvenance`)**: required on every call. Supplies
  `toolName`, `toolVersion`, and `tier` directly to the normalizers
  (`normalizeSarif`, `normalizeJunit`, `normalizeCoverage`,
  `normalizeToolJson`).
- **`toolPack` (`ToolPackPins`)**: optional on `EvidenceInput` in
  `packages/evidence/src/runtime.ts`. When omitted, `checkedPins` returns
  `undefined` and the encrypted normalized payload does not contain a
  `toolPack` object. When present, `checkedPins` verifies:
  - `toolId` and `version` match `provenance.toolName` and
    `provenance.toolVersion` (`provenance.tier` must be `0`, semver version,
    valid tool ID; `eslint-json` requires `eslint` and `vitest-json` requires
    `vitest`)
  - `normalizer` matches the ingestion format
  - `configurationRef` matches the bounded identifier pattern
  - `tool-json` reports have `origin: 'executed'`
  - `snapshot` has `tenantId`, `reviewRunId`, and `headSha` matching the
    authorized artifact binding, plus a UUID `snapshotId` and 64-hex
    `contentHash`

Because `toolPack` is included in the encrypted plaintext JSON and its SHA-256
`plaintextDigest`, an identical replay is idempotent while a changed pin for
the same binding fails with `reason: 'conflict'`.

## Producer paths to `EvidenceRuntime.ingest`

| Producer path                                   | Entry point                                                                                                                          | Call site                                                 | Formats                                                                 | `provenance`                                                           | `toolPack` pins     | Missing pin fields                                                                       |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------- |
| CLI (`ingest`)                                  | `runEvidenceCommand` in `packages/evidence/src/cli.ts`                                                                               | `runtime.ingest(...)` (`cli.ts:159`)                      | `sarif`, `junit`, `lcov`, `cobertura-xml`, `eslint-json`, `vitest-json` | Passed from `OperatorConfig.provenance`                                | Missing             | `normalizer`, `configurationRef`, `snapshot` (and `toolPack` object as a whole)          |
| Workflow artifact ingestion (`ingest-workflow`) | `runWorkflowArtifactCommand` in `packages/evidence/src/workflow-artifact.ts` (also invoked from `cli.ts`)                            | `runtime.ingest(...)` (`workflow-artifact.ts:145`)        | `sarif`, `junit`, `lcov`, `cobertura-xml`, `eslint-json`, `vitest-json` | Passed from caller `input.provenance`                                  | Missing             | `normalizer`, `configurationRef`, `snapshot` (and `toolPack` object as a whole)          |
| API upload                                      | `registerEvidenceUploads` (`POST /evidence/uploads`) in `apps/api/src/evidence-upload.ts`                                            | `options.runtime.ingest(...)` (`evidence-upload.ts:362`)  | `sarif` only                                                            | Passed from `admission.provenance`                                     | Missing             | `normalizer`, `configurationRef`, `snapshot` (and `toolPack` object as a whole)          |
| Pack runner                                     | `runToolPackReport` in `packages/evidence/src/tool-pack-runner.ts` (used by `threat-pack.ts:150` for `semgrep` and `gitleaks` SARIF) | `ports.ingest(input, signal)` (`tool-pack-runner.ts:200`) | `sarif`, `junit`, `lcov`, `cobertura-xml`, `eslint-json`, `vitest-json` | Built as `{ toolName: toolId, toolVersion: selectedVersion, tier: 0 }` | Present (`receipt`) | None at the runner boundary; depends on caller supplying a real `EvidenceRuntime.ingest` |

## Notes on existing paths

- **CLI (`packages/evidence/src/cli.ts`)**: operators select format and
  optional tool-JSON origin through `selectIngest`. Neither the CLI config nor
  the command builds a `toolPack` object, so artifacts ingested via `ingest`
  record only `provenance`.
- **Workflow artifact ingestion (`packages/evidence/src/workflow-artifact.ts`)**:
  validates a v1 manifest with `binding`, `source` (`repository`, `runId`,
  `artifactId`, `headSha`, `member`), and `report` (`format`, `origin?`, `size`,
  `sha256`). It passes `provenance` to `runtime.ingest` without constructing
  `toolPack`.
- **API upload (`apps/api/src/evidence-upload.ts`)**: verifies GitHub Actions
  OIDC claims and delegates admission to `EvidenceUploadAdmission`. It accepts
  base64-encoded SARIF only and forwards `admission.provenance` to
  `options.runtime.ingest` without `toolPack`.
- **Pack runner (`packages/evidence/src/tool-pack-runner.ts`)**: snapshots the
  validated tool pack selection, `configurationRef`, and `snapshot`, enforces
  `origin: 'executed'` for JSON formats, and forwards the frozen `receipt` as
  `toolPack`.

## Test coverage gap

Before this inventory:

- `packages/evidence/test/tool-pack-runner.test.ts` covered all six formats,
  but its `ingest` port called `normalizeSarif`, `normalizeJunit`,
  `normalizeCoverage`, and `normalizeToolJson` directly rather than running
  through `createEvidenceRuntime` (except one malformed SARIF check).
- `packages/evidence/test/tool-artifact-pins.test.ts` tested the encrypted
  `createEvidenceRuntime` round trip and replay conflict, but only for `sarif`.

`packages/evidence/test/producer-pin-coverage.test.ts` adds a parameterized
round trip from `runToolPackReport` through `createEvidenceRuntime` to
downloaded normalized content for `junit`, `lcov`, `cobertura-xml`,
`eslint-json`, and `vitest-json` using synthetic reports and owned in-memory
stores. It verifies that exact `toolId`, `version`, `normalizer`,
`configurationRef`, and `snapshot` identity survive encryption and download,
and that a changed-pin replay conflicts.

## Out of scope

This inventory is read-only documentation plus non-SARIF round-trip test
coverage. It leaves the following unchanged and open under #378:

- Selecting a trusted tool registry and update authority
- Enforcing the evaluation regression gate before updates are promoted
- Adding `toolPack` pins to the CLI, workflow artifact ingestion, and API
  upload producers
- Production storage adapters and live execution verification
