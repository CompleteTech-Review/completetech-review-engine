# Offline browser flag dependency check

`findBrowserFlagDependencies` compares caller-normalized `before` and `after`
feature usage snapshots using the normalized record shapes from
`browser-support-check`, explicit caller-decoded flag requirements, and pinned
support table revisions. It does not infer browser settings, prefix handling,
numeric version equivalence, or runtime availability.

## Semantics

Each snapshot supplies:

- `complete`: whether the snapshot's usage inventory is complete.
- `usages`: caller-normalized usages with a unique `id`, `feature`, and `source`.
- `targets`: exact `(browser, version)` tuples with optional caller-declared
  `enabledFlags`.
- `table`: an optional support table with a `revision` and `entries`.
- `expectedTableRevision`: an optional revision pin; a mismatch yields
  `indeterminate` with reason `table-revision-mismatch`.

Unlike `checkBrowserSupport`, omitted `flags` on a support entry are treated as
missing flag information (`state: 'unknown'`, `reason: 'missing-flags'`) rather
than unconditional support. Callers must pass an explicit empty array (`flags: []`)
to assert unconditional support.

A `supported` entry with non-empty `flags` is classified as `flag-gated` when any
required flag is missing from the target's `enabledFlags`, and as `flag-enabled`
when all required flags are explicitly enabled by the target. Conflicting rows for
the same `(feature, browser, version)` tuple (different `support`, missing vs.
explicit `flags`, or differing canonical flag sets) yield `indeterminate` with
reason `conflicting-entries`.

Occurrences are matched across snapshots by the exact case-sensitive tuple
`(id, feature, browser, version)`. Results are partitioned into:

- `newDependencies`: newly flag-gated matched occurrences, or unmatched gated
  occurrences when `before.complete` is `true` and the before snapshot evaluated
  the same exact `(browser, version)` target.
- `changedFlags`: matched occurrences where both snapshots require flags and the
  canonical required flag set changed.
- `removedFlagDependencies`: matched occurrences that required flags in `before`
  and have explicit unconditional support in `after`.
- `satisfiedByEnabledFlags`: occurrences in `after` whose required flags are all
  explicitly enabled by the target.
- `unchangedDependencies`: matched occurrences that remain `flag-gated` with the
  same canonical required flag set.
- `indeterminate`: missing targets, missing table/revision, revision mismatch,
  missing entry, missing flag data, conflicting rows, unmatched gated usages
  whose target was not evaluated by `before`, or unmatched gated usages when
  `before.complete` is `false`.

## Bounds and determinism

Each snapshot is bounded to 1,000 usages, 1,000 targets, 1,000 table entries,
10,000 usage/target pairs, 32 flags per entry or target, 128-character symbolic
identifiers, and 512-character relative POSIX paths. Sparse arrays, duplicate usage
IDs, and duplicate targets with conflicting `enabledFlags` throw
`invalid normalized input`. Extra fields are not copied. Flag arrays and all
output buckets are sorted using UTF-16 code-unit order.

## Scope and open items

This module is internal to `@ctr/evidence` and is not exported from the package
entry point. Provenance reports `static_tool` and carries both validator versions
and table revisions. It does not execute browsers, fetch support data, or alter
sandbox/CI integration; those remain open for runtime owners.
