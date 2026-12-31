# Cache format binding

## Summary

`createCachedToolPackExecutor` keys `MemoryToolResultStore` on five fields:

`{ tenantId, toolId, version, configDigest, blobDigest }`

The validated pack declaration's `normalizer` format is **not** passed in
`ToolPackExecution` (`{ toolId, version, configurationRef, snapshot, maxReportBytes }`)
and is **not** part of `ToolResultKey`.

This note records what happens offline when a caller keeps `tenantId`, `toolId`,
`version`, `configurationRef`, `configDigest` and `blobDigest` constant while
changing the validated pack declaration's `normalizer`, and returns to the
original declaration. No cache key, sandbox boundary or trusted configuration
contract was changed.

## Supported format byte ceilings

| Format          | Tool ID constraint | Ceiling constant      | Limit  |
| --------------- | ------------------ | --------------------- | ------ |
| `sarif`         | any valid ID       | `SARIF_MAX_BYTES`     | 4 MiB  |
| `eslint-json`   | `eslint` only      | `TOOL_JSON_MAX_BYTES` | 4 MiB  |
| `vitest-json`   | `vitest` only      | `TOOL_JSON_MAX_BYTES` | 4 MiB  |
| `junit`         | any valid ID       | `JUNIT_MAX_BYTES`     | 8 MiB  |
| `lcov`          | any valid ID       | `COVERAGE_MAX_BYTES`  | 16 MiB |
| `cobertura-xml` | any valid ID       | `COVERAGE_MAX_BYTES`  | 16 MiB |

## Observed behavior

Verified by `packages/evidence/test/cache-format-binding.test.ts` through
`runToolPackReport`, `createCachedToolPackExecutor`, `MemoryToolResultStore`,
and local `createEvidenceRuntime.ingest` (with real AES-256-GCM envelope
wrapping):

1. **Format mismatch hits the cache instead of re-executing.** Switching
   `normalizer` across `sarif -> junit`, `junit -> lcov`, `lcov -> cobertura-xml`,
   `cobertura-xml -> sarif`, `eslint-json -> sarif`, and `vitest-json -> junit`
   produces a cache hit with no second call to the underlying executor.
   `MemoryToolResultStore.metrics(toolId)` increments `hits` on the mismatched
   lookup even though the returned bytes are not valid for the new normalizer.
2. **Incompatible bytes cannot become evidence for the new format.**
   - When the cached bytes fit within the new format's byte ceiling, `ingest`
     normalizes them under the declared format and rejects the incompatible
     payload with `EvidenceRuntimeError` (`reason: 'invalid'`). No metadata
     row is reserved and no object is written to storage.
   - When the cached bytes exceed the new format's byte ceiling (for example,
     `lcov` bytes of `SARIF_MAX_BYTES + 1` replayed under `sarif`),
     `runToolPackReport` rejects them with `ToolPackRunnerError`
     (`reason: 'invalid_report'`) before calling `ingest`, with no metadata or
     object-store side effects.
3. **Returning to the original declaration succeeds from cache.** Re-running
   with the original `normalizer` reuses the cached bytes without re-executing
   the tool, stores sealed evidence bound to the new `artifactId`, preserves
   `sourceDigest`, and pins `toolPack.normalizer` to the original format.

## Cache identity limits

- **Normalizer is absent from the cache key and executor projection.** If a
  caller changes output format without changing `configDigest`, the cache cannot
  distinguish the two formats and serves stale-format bytes as hits. Callers
  that rely on this cache must ensure `configDigest` covers every parameter that
  determines the tool's output format, or avoid sharing a key across formats.
- **No self-healing on format-mismatch hits.** Because the cache hit skips
  execution, a format change with an unchanged key repeatedly hits and fails
  normalization (inflating `hits` metrics) rather than executing the tool for
  the new format.
- **Format-ceiling mismatch is only caught at the runner boundary.**
  `maxReportBytes` is passed to `execute` for storage admission on misses, not
  used as part of cache lookup. A larger entry cached under `lcov` or `junit`
  is returned on a `sarif` hit and rejected by `runToolPackReport`.
- **Cross-format ambiguity is not proven impossible for arbitrary bytes.** The
  test verifies the minimal synthetic payloads for the tested pairs are rejected
  by the target normalizers. It does not prove that no possible byte sequence
  could ever satisfy two different parsers simultaneously.

## Limits of local evidence

- All tests run in-process with `MemoryToolResultStore`, in-memory metadata and
  object maps, and a local AES-256-GCM key wrapper. This is not KMS, Postgres,
  Temporal, S3, or a production sandbox runner.
- Synthetic report fixtures stand in for real tool execution. Trusted config
  digest derivation, real sandbox isolation, and durable cache metrics remain
  open work outside this change (see `docs/architecture/tool-result-cache.md`).
