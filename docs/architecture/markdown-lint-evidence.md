# DocSmith markdownlint Tier 0 evidence

`normalizeMarkdownLintEvidence` is an internal, offline Tier 0 normalizer that
sits beside [internal documentation links](internal-doc-links.md) for DocSmith's
markdownlint baseline. It accepts caller-supplied normalized markdownlint
diagnostics, a scoped inventory of reviewed Markdown files, changed-file line
ranges, and trusted execution provenance.

## Contract

- Provenance must attest `toolName: 'markdownlint'`, a non-empty trimmed
  `toolVersion`, `tier: 0`, and `origin: 'executed'`. Missing, non-executed or
  non-Tier-0 provenance is rejected with `NormalizationError('invalid_provenance')`.
- Evidence is always capped at `source: 'static_tool'` and
  `evidenceLevel: 'static_tool'`.
- Reviewed Markdown files must be canonical, unique, repository-relative POSIX
  paths ending in `.md`, `.markdown` or `.mdx` (up to 2,000 files, 512 chars
  each). Diagnostics must target a file in that inventory and are normalized to
  canonical relative paths.
- Diagnostics are correlated against `changedFiles` by relative path and line
  range overlap (`changed_line` when `[startLine, endLine]` overlaps any changed
  range, `changed_file` when the file changed outside the warning range, and
  `unchanged_file` otherwise).
- Separate rules on the same line are preserved. Repeated observations of the
  same `(path, ruleId, startLine, endLine, column)` tuple are collapsed to one
  record. Output arrays and records are sorted deterministically without locale
  dependence and frozen.
- Extra fields on diagnostic inputs — including excerpts, message text and
  suggested fixes — are never read or copied to the output.
- Coverage distinguishes `coverage: 'complete'` (`status: 'clean'` or
  `'findings'`) from `coverage: 'unavailable'` (`status: 'unavailable'`,
  `reviewedFileCount: null`, empty `reviewedFiles` and `diagnostics`).

## Scope and limits

This module does not execute markdownlint, run repository scripts, follow links,
evaluate prose quality, modify manifests or UI, or activate any sandbox. It is
not re-exported from the `@ctr/evidence` package entry point. Trusted execution
attestation, scoped inventory collection, Vale integration, sandbox activation,
and owner decisions remain outside this module.
