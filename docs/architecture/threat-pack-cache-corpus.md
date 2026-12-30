# ThreatSentinel baseline corpus cache replay

`packages/evidence/test/threat-pack-cache-corpus.test.ts` runs all five
fictional cases in
`fixtures/evaluation/threat-sentinel-baseline-v1/corpus.json` through the real
`runThreatPack`, `createCachedToolPackExecutor`, `MemoryToolResultStore`, and
`normalizeSarif` implementations using inert SARIF payloads and local ports.

## Observed cache behavior

| Case                       | Cold calls (semgrep / gitleaks) | Warm total calls (semgrep / gitleaks) | Store metrics on replay (semgrep / gitleaks) | Pack status (cold / warm) |
| -------------------------- | ------------------------------- | ------------------------------------- | -------------------------------------------- | ------------------------- |
| `mixed-both-tools`         | 1 / 1                           | 1 / 1                                 | hits 1, misses 1 / hits 1, misses 1          | `complete` / `complete`   |
| `clean-both-tools`         | 1 / 1                           | 1 / 1                                 | hits 1, misses 1 / hits 1, misses 1          | `complete` / `complete`   |
| `clean-changed-lines-only` | 1 / 1                           | 1 / 1                                 | hits 1, misses 1 / hits 1, misses 1          | `complete` / `complete`   |
| `partial-gitleaks-failed`  | 1 / 1                           | 1 / 2                                 | hits 1, misses 1 / hits 0, misses 2          | `partial` / `partial`     |
| `missing-report-not-clean` | 1 / 1                           | 1 / 2                                 | hits 1, misses 1 / hits 0, misses 2          | `partial` / `partial`     |

Key observations verified by the test:

- **Cold and warm parity:** Both cold and warm runs score identically against
  the independent corpus labels (`truePositives: 3`, `extras: 0`, `misses: 0`,
  `precision: 1`, `recall: 1`), including `partial-gitleaks-failed` where the
  surviving `semgrep` finding is retained and `gitleaks` remains
  `execution_failed`.
- **Changed-range and binding independence:** Reusing the cached report bytes
  on a second admitted run with different `changedFiles` ranges, `headSha`,
  `reviewRunId`, `snapshotId`, and artifact IDs produces zero additional tool
  executions while freshly invoking `ingest` with the new bindings, `toolPack`
  receipts, and tier-0 provenance. Changed-line observations are recomputed
  against the second run's changed ranges rather than reused from the first.
- **Failed and empty reports are not cached:** Failed tool executions
  (`partial-gitleaks-failed`) and zero-byte reports (`missing-report-not-clean`)
  bypass cache insertion and execute again on replay. Neither becomes a
  `complete` or clean result.
- **Fork configuration digest isolation:** On a fork, switching from the
  repository configuration namespace to the platform namespace, or changing the
  trusted platform configuration digest, misses the cache and executes both
  tools again. Repeating the fork with the same digest hits the new entries.
- **Unavailable runs stay unavailable:** A fork run with a missing or empty
  `platformConfigRef` returns `unavailable` (`platform_config_unavailable`)
  with zero digest-resolver, executor, or ingestion calls even when the cache
  already holds entries for the same blob digest and tool versions.

## Offline limits

- No scanner binaries (`semgrep`, `gitleaks`), container runtimes, sandbox
  isolation (microVM or gVisor), credentials, network calls, or production cache
  wiring are used.
- `resolveDigests` computes synthetic SHA-256 digests locally from the test's
  in-memory configuration selection and snapshot `contentHash`. Production
  trusted digest derivation, authoritative GitHub repository ID binding,
  durable cache storage, and live metrics export remain open under
  `CTR-E08-F04-T01` (#369), `CTR-E08-F06-T02` (#374), and `CTR-E12-F02-T04`
  (#423).
- `runThreatPack` attaches `configuration` to the frozen execution input at
  runtime; the base `ToolPackExecution` type does not declare `source`.
  Enforcing namespace separation in production digest resolution remains the
  caller's responsibility.
