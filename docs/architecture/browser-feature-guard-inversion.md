# Browser feature guard inversion check

`findBrowserFeatureGuardInversions` extends offline browser support comparison to
retained feature usages inside explicit positive or negative capability guards.
It builds on `checkBrowserSupport` and identifies exact `(browser, version)`
targets that newly reach an unsupported usage after a guard polarity inversion
or branch swap.

## Input contract

The caller supplies:

- `before` and `after`: arrays of caller-normalized guarded feature usages. Each
  item extends `FeatureUsage` (`feature`, `source`) with a unique snapshot `id`
  and an explicit `guard`:
  - `guard.feature`: normalized capability identifier tested by the guard.
  - `guard.polarity`: `'positive'` (presence check) or `'negative'` (absence
    check).
  - `guard.branch`: `'then'` or `'else'`.
- `targets`: exact resolved `(browser, version)` tuples (deduplicated by exact
  string tuple; versions are opaque strings with no numeric coercion).
- `table`: optional `checkBrowserSupport` support table (`revision` and
  `entries`).
- `expectedTableRevision`: optional revision pin; when the table carries a
  different revision, every retained usage/target pair is classified as
  `indeterminate` with reason `table-revision-mismatch`.

Usages are matched across `before` and `after` by the exact tuple `(id, feature)`.
Added usages, removed usages, and usages whose `id` is reused for a different
feature are not retained usages and are skipped (added unsupported usages belong
to `findBrowserSupportRegressions`).

Inputs are bounded to 1,000 `before` usages, 1,000 `after` usages, 1,000 targets,
1,000 table entries, 10,000 usage/target pairs per snapshot, 32 flags per table
entry, 128-character symbolic identifiers, and 512-character relative POSIX paths.
Malformed inputs, sparse arrays, duplicate usage IDs within a snapshot, and
missing or invalid guard descriptors throw `invalid normalized input`. Extra
input properties are never copied into output records.

## Evaluation semantics

For each retained usage and exact target, both `before.guard` and `after.guard`
are evaluated against `table` via `checkBrowserSupport`:

- Only a definite capability answer for that exact `(browser, version)` is
  evaluated:
  - `supported` (unconditional, with no flags) means the tested capability is
    present.
  - `unsupported` means the tested capability is absent.
  - `partial` (including `supported` entries carrying `flags`, which
    `checkBrowserSupport` reports as `partial` with reason `support-flags`) and
    `unknown` (`missing-targets`, `missing-table`, `missing-table-revision`,
    `missing-entry`, `conflicting-entries`, `table-unknown`) do not provide a
    definite answer and yield `reachability: 'indeterminate'`.
- For definite answers, branch reachability is
  `(capabilityPresent === (polarity === 'positive')) === (branch === 'then')`.

Each `(retainedUsage, target)` pair is partitioned deterministically (UTF-16
code-unit order) into one of four buckets while keeping `tableRevision`,
`source`, `beforeSource`, `target`, and full guard/usage diagnostics:

- `newlyReachedUnsupported`: definitely `unreachable` in `before`, definitely
  `reachable` in `after`, and `usageStatus === 'unsupported'`.
- `unchangedUnsupported`: definitely `reachable` in both `before` and `after`,
  and `usageStatus === 'unsupported'` (such as an unchanged unsupported fallback
  or an equivalent guard rewrite keeping the branch reachable).
- `indeterminate`: either guard has `reachability === 'indeterminate'`, or an
  `after`-reachable usage has `partial` (including flag-gated `support-flags`)
  or `unknown` support, or `expectedTableRevision` mismatched.
- `unaffected`: both guards are definite and either `after` is `unreachable`
  (including double inversions and newly guarded usages) or the usage is
  unconditionally `supported` (such as an unchanged supported fallback).

## Limitations and scope

- This module is internal to `@ctr/evidence` and is not exported from the package
  entry point. Shared exports, agent manifests, and sandbox wiring are unchanged.
- It does not parse application code, extract guards or feature usages, evaluate
  compound boolean expressions, execute browsers, fetch support databases, or
  authenticate caller-supplied inputs or table revisions.
- Optional flag support is never treated as unconditional support for either a
  tested capability or a guarded feature usage.
- Provenance reports `evidenceLevel: 'static_tool'` along with validator
  versions and table revision metadata; it never implies runtime verification,
  browser tests, or CI execution. Sandbox packaging, extraction, and UI
  integration remain open for runtime owners.
