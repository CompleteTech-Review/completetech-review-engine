# PipelineGuard partial retry storage proof

`packages/evidence/test/pipeline-partial-retry-storage.test.ts` proves offline
recovery when only one PipelineGuard tool (`actionlint`, `zizmor`, or
`hadolint`) needs another attempt. It drives `runPipelinePackReports` through
`createEvidenceRuntime` using local in-memory metadata and immutable object
store doubles plus AES-256-GCM envelope wrapping, matching the unit-only harness
in `packages/evidence/test/pipeline-pack-storage.test.ts`.

## Scenarios covered

Each of the three tools is tested as the sole failed selection under two failure
modes (six cases total):

1. **Execution failure** — the executor returns `{ status: 'failed' }`, producing
   `{ status: 'failed', reason: 'execution_failed' }`.
2. **Normalization failure** — the executor returns malformed SARIF, producing
   `{ status: 'failed', reason: 'ingestion_failed' }`.

Retry orchestration stays entirely inside the test:

1. **Initial attempt** — all three pinned synthetic declarations
   (`actionlint` 1.7.7, `zizmor` 1.12.1, `hadolint` 2.12.0, `normalizer: 'sarif'`)
   run against one snapshot. The two successful siblings write encrypted
   artifacts and metadata rows (`objects.size === 2`, `rows.size === 2`). The
   failed selection writes nothing and its binding is denied by `issueDownload`.
2. **Targeted resubmission** — only the failed selection is resubmitted against
   the same snapshot, `expiresAt`, `changedFiles`, and artifact binding with a
   corrected synthetic SARIF report. The retry executor runs once for the failed
   tool only; successful siblings are never executed again and their stored
   ciphertext bytes remain untouched.
3. **Clean-run equivalence** — all three resulting receipts and decrypted
   normalized artifacts are compared with deep equality against a clean
   single-pass execution, covering:
   - pinned tool versions and `normalizer: 'sarif'`
   - per-tool configuration references (`pipelineguard-v1-<toolId>`)
   - snapshot metadata
   - changed paths and admitted lines (`.github/workflows/ci.yml:10`,
     `.github/workflows/release.yml:18`, `Dockerfile:5`)
   - `source: 'static_tool'`, `evidenceLevel: 'static_tool'`, `tier: 0`
   - `sourceDigest` matching the input SARIF bytes and ciphertext omitting
     plaintext rule identifiers
4. **Cross-head binding rejection** — resubmitting either successful sibling
   under a different `headSha` while reusing its `artifactId` fails with
   `ingestion_failed`, leaves stored bytes and row counts unchanged, and is
   denied by `issueDownload`.

## Scope and limits

This is an offline unit proof using synthetic declarations and in-memory storage
doubles. It does not run real `actionlint`, `zizmor`, or `hadolint` binaries,
add automatic retry orchestration to production code, validate approved
production tool pins, or exercise deployed Postgres, S3, KMS, Temporal, or
sandbox isolation.
