# PipelineGuard pin rollover storage replay

`packages/evidence/test/pipeline-pin-rollover-storage.test.ts` exercises a
single-tool version pin change for the PipelineGuard pack (`actionlint`,
`zizmor`, and `hadolint`) across two admitted snapshots. It drives
`runPipelinePackReports` through the real `createEvidenceRuntime` ingestion and
download path using the local in-memory metadata store, immutable object store,
and AES-256-GCM key wrapping doubles from
`packages/evidence/test/pipeline-pack-storage.test.ts`.

## What the local replay establishes

The test is parameterized so each of the three tools is rolled over in turn
while the other two declared pins stay fixed:

1. **Baseline snapshot (`snapshotV1`, `packV1`)** — runs `actionlint` 1.7.7,
   `zizmor` 1.12.1, and `hadolint` 2.12.0 with distinct admitted artifact
   bindings. Reads back all three normalized reports and verifies `sourceDigest`,
   `source: 'static_tool'`, `evidenceLevel: 'static_tool'`, `tier: 0`,
   `tool.name`/`tool.version`, `toolPack` receipt provenance (including
   `configurationRef` and `snapshot`), finding `path`/`startLine`/`endLine`
   within the initial changed-line window, and ciphertext omitting plaintext
   rule identifiers.
2. **Updated snapshot (`snapshotV2`, `packV2`)** — bumps only the single
   selected tool pin while reusing the same finding template and rule IDs
   (`actionlint-rule`, `zizmor-rule`, `hadolint-rule`) and issuing fresh
   distinct bindings. Unchanged tools reuse identical source report bytes
   (`sourceDigest` matches Run 1); the rolled-over tool updates
   `tool.driver.version` to satisfy `normalizeSarif`'s provenance check in
   `packages/evidence/src/sarif.ts`, so its `sourceDigest` differs while its
   finding coordinates stay identical. Verifies updated `headSha`/snapshot
   provenance, the updated version for the changed tool only, and
   `static_tool` evidence level.
3. **Stale selection against updated pack** — submits the old v1 version for
   the rolled-over tool alongside unchanged sibling versions against `packV2`
   and `snapshotV2`. Verifies that only the stale tool fails with
   `reason: 'invalid'`, the executor is not called for it, no object or
   metadata row is written under the rejected binding, `issueDownload` denies
   access, and both sibling tools succeed with ready evidence.
4. **Reordered selections and alternate changed-line window** — reverses the
   selection order and supplies a different `changedFiles` window against
   `packV2`. Verifies that result ordering matches input ordering, only the
   stale tool fails with no stored artifact or metadata row, sibling reports
   still normalize with identical provenance and finding coordinates, all 12
   invocations used distinct artifact IDs and object keys, and all stored
   ciphertext bytes from runs 1 and 2 remain unchanged.

Note on changed-line handling: `runPipelinePackReports` and `runToolPackReport`
validate `changedFiles` with `indexChangedLines`, while `normalizeSarif` in
`packages/evidence/src/runtime.ts` does not filter SARIF results against
`changedFiles`. The replay confirms that passing a different valid window still
preserves normalized SARIF findings and prior stored reports; downstream
changed-line filtering is outside this path.

## What remains unverified

This is an offline unit replay with synthetic inputs and in-memory storage
doubles. It does not:

- run real `actionlint`, `zizmor`, or `hadolint` binaries or validate native
  scanner output conversion;
- change approved production tool pins or verify network access;
- exercise deployed Postgres, S3, KMS, Temporal orchestration, sandbox
  isolation, or GitHub Actions run history;
- prove downstream changed-line filtering of SARIF findings outside
  `runPipelinePackReports` and `createEvidenceRuntime`.

Those require the respective integration owners and live environments.
