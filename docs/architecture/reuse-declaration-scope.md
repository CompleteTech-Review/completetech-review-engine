# Offline REUSE declaration scope change check

`evaluateReuseDeclarationScopeChange` checks for newly uncovered files when
normalized REUSE declaration scopes change between a trusted `before` inventory
and a trusted `after` inventory. It is an internal, offline, pure function in
`@ctr/evidence` with no I/O, no tool execution, no glob expansion, and no
package-entry re-export.

It reuses provenance, error, and metadata-category conventions from
[offline REUSE file coverage](reuse-file-coverage.md).

## Supported input subset

Callers supply:

- `before` and `after` snapshots, each containing:
  - `complete`: whether the snapshot covers the full in-scope file inventory.
  - `files`: records with `{ path, observed, headerHasLicense, headerHasCopyright }`.
    Only boolean presence flags are read; author names, copyright holder strings,
    and license text are never stored or copied.
  - `declarations`: records with `{ id, precedence, suppliesLicense, suppliesCopyright, expansionComplete, matchedPaths }`.
    `precedence` is a finite safe integer where higher values override lower
    values. `matchedPaths` must already be expanded into exact normalized
    repository-relative POSIX paths.
- `movedFiles` (optional): explicit `{ from, to }` pairs linking a path in
  `before.files` to a distinct path in `after.files`.
- `provenance`: independently supplied `{ origin, tool, version }`.

Paths follow the exact same rules as `reuse-file-coverage`: non-empty, trimmed,
free of ASCII control characters, relative POSIX paths with no leading or
trailing slash, no backslashes, no Windows drive prefix, no empty segments, and
no `.` or `..` segments. Matching is exact and case-sensitive. Duplicate file
paths, duplicate declaration IDs, duplicate matched paths within a declaration,
and invalid move references throw `ReuseCoverageError` with fixed messages that
do not echo raw paths.

## Resolution and change semantics

For each file and each metadata category (`license` and `copyright`), a snapshot
resolves to one of four states:

1. `covered` (`provider: 'header'`): `file.observed` is `true` and the
   independent file header flag for that category is `true`.
2. `covered` (`provider: 'declaration'`): no header fallback applies, the
   highest-precedence applicable declarations all supply the category, and no
   other declaration with `expansionComplete: false` has precedence greater than
   or equal to that maximum while omitting the category.
3. `ambiguous`: the highest-precedence applicable declarations disagree on
   whether they supply the category. `conflictingDeclarationIds` lists all
   conflicting top-precedence declarations.
4. `incomplete`: coverage cannot be proven absent because `snapshot.complete` is
   `false`, `file.observed` is `false`, or an incomplete-expansion declaration
   (`expansionComplete: false`) could match or override the file.
5. `missing`: none of the above apply and no known source supplies the category.

Comparing `before` and `after` produces one category change kind per category:

- `newly_uncovered`: `covered` -> `missing`. Emits `newly-uncovered-license`,
  `newly-uncovered-copyright`, or `moved-file-uncovered` (with `beforePath`)
  listing `lostDeclarationIds`.
- `covered_with_fallback`: `covered` -> `covered` where at least one covering
  declaration was lost or the provider changed (for example, declaration to
  independent file header or another overlapping declaration). Emits
  `declaration-lost-with-fallback`.
- `ambiguous_precedence`: `after` is `ambiguous`. Emits `ambiguous-precedence`
  with `conflictingDeclarationIds`.
- `incomplete_expansion`: `after` is `incomplete`. Emits `partial-scan` when
  caused by `!after.complete` or `!afterFile.observed`, or
  `incomplete-expansion` when caused by a declaration with
  `expansionComplete: false`.
- `stable_covered`, `newly_covered`, `still_missing`.

Files present only in `before` (and not mapped via `movedFiles`) are marked
`removed_from_after`. When `after.complete` is `false`, they emit
`unobserved-in-partial-after` rather than being reported as confirmed removals
or newly uncovered files.

## Determinism, bounds, and provenance

Output `files` are sorted by `(path, beforePath)` and `diagnostics` are sorted by
`(path, code, category)`. All inputs are snapshotted once (including array
lengths and getter-backed fields) and never mutated.

Limits are 10,000 files per snapshot, 5,000 declarations per snapshot, 20,000
total declaration match entries per snapshot, 10,000 move entries, 1,024 UTF-16
units per path, 256 UTF-16 units per declaration ID or provenance string,
1,000,000 total text UTF-16 units across both snapshots and moves, and 200
returned diagnostics. `summary` counts and `totalDiagnostics` remain exact when
`diagnosticsTruncated` is `true`.

Only caller-asserted `executed` origin maps to `evidenceLevel: 'static_tool'`;
`caller_claimed` and `model_inferred` map to `'model_inferred'`. This is a
ceiling, not verification of execution.

## Evidence limits and non-goals

This helper does not expand globs, parse `REUSE.toml` or `.reuse/dep5`, execute
REUSE or ScanCode tools, verify live provenance, interpret legal obligations, or
emit compliance or release verdicts. Sandbox execution, tool-pack integration,
and owner review of compliance boundaries remain open outside this offline
component.
