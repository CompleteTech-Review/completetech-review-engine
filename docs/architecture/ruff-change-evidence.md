# Offline Ruff SARIF change evidence

`normalizeRuffChangeEvidence` adapts CleanCode's Tier 0 Ruff findings supplied as
SARIF 2.1.0 bytes against head-side changed lines. It reuses `normalizeSarif`
from `sarif.ts` and `indexChangedLines` / `matchChange` from `changed-lines.ts`.

## Provenance and evidence ceiling

- The caller must supply independent `TrustedToolProvenance` with
  `toolName: 'ruff'` and `tier: 0`. Any other tool name, tier, malformed
  provenance, or mismatch with the SARIF `run.tool.driver` fails with
  `NormalizationError('invalid_provenance')`.
- Report metadata (`source`, `evidenceLevel`, `tier`, `properties`, or version
  claims outside the matched driver) is never promoted to trusted version or
  evidence information.
- Output always records `source: 'static_tool'`, `evidenceLevel: 'static_tool'`,
  `tier: 0`, and copies only the caller-verified tool identity.

## Range overlap and classification

- Every normalized diagnostic preserves `ruleId`, `message`, `severity`,
  repository-relative `path`, and inclusive `[startLine, endLine]`. Multiple
  rules and duplicate coordinates are kept intact rather than deduplicated.
- Overlap is tested across the full inclusive diagnostic range using binary
  search on the sorted, merged changed-line ranges, so a diagnostic is
  classified as `changed_line` even when only its interior overlaps a change.
- Diagnostics that do not overlap changed lines retain their distinction via
  `ChangeMatch`: `changed_file` (in a changed file, outside changed lines),
  `unchanged_file` (file absent from `changedFiles`), and `unmapped` (reserved
  for unmapped locations, counted separately).
- An empty `observations` array or zero `changedLine` count does not assert
  whole-file cleanliness, scan completeness, or that tests, drills, or load
  tests ran.

## Bounds and scope

All SARIF byte-size, nesting-depth, result-count, UTF-8, path-safety, and
content-free `NormalizationError` guarantees come from `normalizeSarif`. All
returned objects and arrays are frozen, and inputs are never mutated.

This module is internal and offline: it is not exported from the package entry
point and does not execute Python, run Ruff, read project lint configuration, or
modify sandbox activation, manifests, or UI. Live sandbox execution, version
pinning, and integration wiring remain open for the evidence and CleanCode
owners.
