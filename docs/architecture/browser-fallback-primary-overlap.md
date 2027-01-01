# Offline browser fallback/primary overlap check

`detectBrowserFallbackPrimaryOverlap` compares caller-normalized `before` and
`after` snapshots to detect compatibility regressions where both a primary
implementation and a fallback execute on the same exact browser version despite
a caller-declared requirement that exactly one implementation execute. It reuses
`checkBrowserSupport` and its pinned support table format without inferring
guard behavior from feature availability, fetching support data, or running a
browser.

## Semantics

Each snapshot supplies:

- `complete`: whether the snapshot's usage inventory is complete.
- `usages`: caller-normalized usages with a unique `id`, distinct `primary` and
  `fallback` paths (each with non-empty `requirements`), and explicit
  target-specific `activations`.
- `targets`: exact `(browser, version)` tuples.
- `table`: an optional support table with a `revision` and `entries`.
- `expectedTableRevision`: an optional revision pin; a mismatch yields
  `uncertain` with reason `table-revision-mismatch`.

A `(usage, target)` pair is classified as `overlap` only when:

1. Exact target, pinned table revision, and matching revision pin (if provided)
   are present.
2. Explicit activation facts report both `primary: 'active'` and
   `fallback: 'active'`.
3. Every prerequisite feature in both paths is `supported` in the pinned table
   with no conflicting rows, missing entries, partial support, or unresolved
   flags.

Missing activation facts (`missing-activation`), `unknown` activation states
(`unknown-activation`), conflicting support rows (`conflicting-entries`),
unresolved flag requirements (`unresolved-flags`), missing entries
(`missing-entry`), partial/unknown support, missing targets, missing table or
revision, and table revision mismatches remain `uncertain`.

Occurrences are matched across snapshots by `(id, browser, version)` and
partitioned into:

- `newOverlaps`: newly overlapping targets (from a non-overlap status in
  `before`, or unmatched when `before.complete` is `true` and `before` evaluated
  the same exact target).
- `unchangedOverlaps`: matched occurrences that remain `overlap` in both
  snapshots.
- `resolvedOverlaps`: matched occurrences that were `overlap` in `before` and
  are definitely non-overlapping (`exclusive`, `no-overlap`, or `inactive`) in
  `after`.
- `uncertain`: uncertain `after` occurrences, overlaps whose matched `before`
  state was `uncertain`, and unmatched overlaps when `before` is incomplete or
  did not evaluate the target.
- `nonOverlapping`: definite non-overlapping occurrences that were not
  previously `overlap`.

## Bounds and determinism

Each snapshot is bounded to 1,000 usages, 1,000 targets, 1,000 table entries,
1,000 activations per usage, 1,000 requirements per path, 10,000 usage/target or
requirement/target pairs, 32 flags per table entry, 128-character symbolic
identifiers, and 512-character relative POSIX paths. Sparse arrays, duplicate
usage IDs, identical primary/fallback path IDs, and duplicate activations with
conflicting states throw `invalid normalized input`. Duplicate targets and
identical duplicate activations are deduplicated. Output buckets, diagnostics,
and flag arrays are sorted using UTF-16 code-unit order so reordered or
duplicated inputs yield identical results.

## Scope and open items

This module is internal to `@ctr/evidence` and is not exported from the package
entry point. Provenance reports `evidenceLevel: 'static_tool'` and carries both
validator versions and table revisions. It does not wire sandbox execution,
modify manifests or public exports, or run browsers; those remain open for
runtime owners.
