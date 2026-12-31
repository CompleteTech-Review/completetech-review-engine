# CleanCode driver consistency and normalizer boundaries

`packages/evidence/test/clean-code-driver-consistency.test.ts` replays synthetic
SARIF 2.1.0 exports for all four supported CleanCode identities—`clippy`,
`golangci-lint`, `sonarqube-import` and `sonarcloud-import`—through
`checkCleanCodeReportCoverage` and `projectCleanCodeResultLinks`. It leaves
runtime behavior, upload activation and provider access unchanged.

## Provenance and normalizer field matrix

Tool names and versions in normalized output always come from the caller's
independently supplied execution metadata (`CleanCodeCiExpectation` and
`report.provenance`), never from embedded report claims. `normalizeSarif`
verifies that every run's `tool.driver.name` and `tool.driver.version` strictly
equal that provenance before copying `provenance.toolName` and
`provenance.toolVersion` into `NormalizedSarif.tool`.

Fields currently checked:

- Scope and identity: `installationId`, `repositoryId`, `headSha`,
  `provenance.tier === 1`, and exact `toolName`/`toolVersion` match between
  expectation, delivery provenance and every run's `tool.driver`.
- Document structure: `version === '2.1.0'`, `runs` length in `1..10`, total
  `results` up to `2000`.
- Result fields: optional `kind` (`'fail'` only), optional `suppressions` (empty
  array only), exactly one `locations` entry, relative `artifactLocation.uri`
  without `uriBaseId` or `index`, positive safe integer `region.startLine` and
  `region.endLine >= startLine`, `ruleId`, `message.text`, and `level` mapped to
  severity.

Fields currently ignored by `normalizeSarif`:

- Document `$schema`.
- Driver metadata outside `name` and `version`: `fullName`, `semanticVersion`,
  `informationUri`, `organization`.
- Run metadata: `tool.extensions`, `versionControlProvenance`, `invocations`,
  `properties`.
- Result metadata: `properties`, `partialFingerprints`, `snippet`,
  `startColumn`/`endColumn`, and `artifactLocation.description`.

Because ignored fields never flow into `NormalizedSarif` or
`CleanCodeResultLinksProjection`, embedded claims cannot relabel trusted
provenance, raise `evidenceLevel`, or redirect a finding link.

## Synthetic fixtures and scenarios

All fixtures are inline synthetic UTF-8 JSON buffers with realistic repository
paths and line ranges (`crates/engine/src/scheduler.rs`,
`crates/engine/src/dispatcher.rs`, `internal/worker/retry.go`,
`packages/core/src/policy.ts`, `apps/api/src/routes/webhooks.ts`).

The suite establishes:

- End-to-end replay of all four supported identities with canary messages and
  embedded `result.properties` claims; `model_inferred` rises to `static_tool`,
  `static_tool` stays `static_tool`, `test_reproduced` is preserved, and
  `evidence.evidenceLevel` remains `static_tool` even for `high` severity.
- Multi-run flattening preserving exact zero-based result indexes while
  ignoring contradictory `driver.fullName`, `driver.semanticVersion`,
  `tool.extensions`, `versionControlProvenance`, `invocations`, `run.properties`
  and `result.properties`.
- Rejection (`invalid_provenance`) when any run in a multi-run export has a
  different `tool.driver.name` or `tool.driver.version`.
- Partial-coverage handling with one valid sibling report (`clippy`), a wrong
  head (`golangci-lint`), an unexpected tool artifact (`semgrep-extra`), and
  missing expected artifacts (`sonarqube-import`, `sonarcloud-import`). The
  valid sibling is admitted, coverage is `complete: false`, and projection
  reports `availability: 'incomplete'` with `correlation: 'unknown'`.
- Rejection of an unexpected tool provenance on an expected artifact ID
  (`mismatched`, `admittedCount: 0`).
- Distinct complete `absent` and `unrelated` states with sanitized card and
  summary strings free of message, snippet, description and property canaries.
- Direct normalizer rejections for unsupported SARIF version, non-`fail` kind,
  non-empty suppressions, path traversal URIs and `uriBaseId`.

## Open boundaries

This suite exercises only offline synthetic exports. Live CI artifact
ingestion, customer SonarQube/SonarCloud access decisions, native format
parsers, production inventory authority and dashboard card wiring remain open
for their respective owners.
