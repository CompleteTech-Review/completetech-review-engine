# Fork cache configuration isolation test

`packages/evidence/test/fork-cache-config-isolation.test.ts` exercises the
configuration boundary across the real `selectToolConfigSource`, `runThreatPack`,
`runToolPackReport`, `createCachedToolPackExecutor`, `MemoryToolResultStore`, and
`normalizeSarif` implementations in an offline test harness.

## Covered cases

- Separate local synthetic `repository` and `platform` catalogs expose the same
  textual reference (`shared-threat-config`) resolving to distinct SHA-256
  effective configuration digests.
- A same-repository run warms the cache for both `semgrep` and `gitleaks` under
  the `repository` namespace digest.
- A subsequent fork run in the same tenant with identical blob bytes
  (`contentHash`) executes both tools under `source: 'platform'` with the
  platform digest; neither repository report is reused.
- Repeating the fork run with fresh artifact bindings hits the platform cache
  entries without executing either tool again while still invoking ingestion
  under the new bindings and `toolPack` receipts.
- A fork run with missing or empty `platformConfigRef` returns
  `platform_config_unavailable` with zero digest-resolver, executor, or
  ingestion calls and zero cached bytes.

## Offline limits

- Catalogs, executors, and SARIF payloads are synthetic and in-memory only. No
  scanner binaries (`semgrep`, `gitleaks`), container runtimes, or network calls
  are used.
- `runThreatPack` attaches `configuration` to the frozen execution input at
  runtime, and the test extracts it in `resolveDigests`. The base
  `ToolPackExecution` type itself does not declare `source`, so enforcing
  namespace separation in production digest resolution remains the caller's
  responsibility.
- `normalizeSarif` and ingestion do not persist configuration `source`
  provenance; retaining `source` alongside runner receipts stays outside this
  test.
- Production trusted configuration registries, authoritative GitHub repository
  ID binding, sandbox isolation (microVM or gVisor), durable cache storage,
  metrics export, and live end-to-end evidence persistence remain open to their
  respective owners (`CTR-E08-F03-T01` / #367 and `CTR-E08-F04-T01` / #369).
- Trusted configuration selection policy in `packages/evidence/src/` is
  unchanged.
