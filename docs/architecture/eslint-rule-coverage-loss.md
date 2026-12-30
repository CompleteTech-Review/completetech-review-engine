# ESLint rule coverage loss detection

`detectEslintRuleCoverageLoss` is an internal, deterministic helper in
`@ctr/evidence` that compares paired platform-owned effective ESLint rule
inventories for changed files. It detects when a previously checked changed file
loses coverage for a trusted set of required CleanCode ESLint rule IDs.

## Supported input

The caller supplies:

- `before` and `after` snapshots, each pinned to `owner: 'platform'`, a valid
  `AnnotationScope` (`installationId`, `repositoryId`, `headSha`), a non-empty
  `toolVersion`, and bounded per-file inventory entries.
- `correspondences`: explicit `fileId`, `beforePath`, and `afterPath` mappings
  so moved files remain linked across snapshots without path guessing.
- `requiredRuleIds`: a trusted, deduplicated list of ESLint rule IDs. Plugin
  namespaces (for example, `@typescript-eslint/no-unused-vars`,
  `sonarjs/no-unused-vars`, and `no-unused-vars`) are kept strictly distinct.

Input bounds follow the same conventions as `clean-code-report-coverage.ts`:

- Up to 100 file correspondences and 100 required rule IDs.
- Up to 200 inventory entries per snapshot and 200 rule entries per file.
- Canonical repository-relative POSIX paths (up to 512 characters) with no `.`
  or `..` segments.
- Rule IDs and tool versions up to 128 characters.

## Classification semantics

Transitions are deterministically ordered by `fileId` and `ruleId`, and all
returned objects are frozen with `source: 'static_tool'`,
`evidenceLevel: 'static_tool'`, and `tier: 0`:

- `coverage_lost`: previously enabled (`error` or `warn`) rule becomes `off`.
- `warning_level_retained`: previously enabled rule remains enabled at `warn`
  (`downgradedToWarn` marks `error` → `warn`).
- `enabled`: previously enabled rule remains `error` (clean runs keep
  `afterDiagnosticCount: 0`).
- `coverage_restored`: previously `off`, `ignored`, `incomplete`, or `absent`
  rule becomes enabled (`error` or `warn`).
- `remained_off`: rule stays `off` without being previously enabled.
- `file_ignored`, `incomplete_inventory`, `run_absent`: explicitly separated
  from zero diagnostics (`afterDiagnosticCount` is `null` for non-checked runs)
  and mark `complete: false`.
- `ambiguous_identity`: duplicate file paths within a snapshot or duplicate rule
  entries within a file are surfaced as issues instead of selecting one entry.

Duplicate `fileId`, `beforePath`, or `afterPath` values in `correspondences`
are rejected with `NormalizationError('invalid_input')`. Non-platform owners or
mismatched installation/repository scopes are rejected with
`NormalizationError('invalid_provenance')`.

## Limitations

This helper is offline and static-only. It does not load ESLint configuration,
evaluate flat-config or override matching, interpret inline disable directives,
run ESLint, or contact external services. The caller is responsible for
producing trusted, platform-owned effective rule inventories and explicit file
correspondences from the execution boundary. It is not exported from the package
root and does not wire findings into product cards, workflows, or live CI.
