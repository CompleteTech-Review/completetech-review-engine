# Offline REUSE file coverage

`evaluateReuseFileCoverage` complements package SPDX expression normalization by
joining caller-normalized REUSE license and copyright presence flags to an
explicitly supplied inventory of in-scope repository files. It is an internal,
offline, pure function in `@ctr/evidence` with no I/O, no tool execution, and no
package-entry re-export.

## Scope and matching semantics

Callers supply:

- `inventory`: exact, case-sensitive normalized repository-relative POSIX paths
  that are in scope. Exclusions and scope selection remain the caller's
  responsibility.
- `observations`: records containing `{ path, hasLicense, hasCopyright }`. Because
  only boolean presence flags are read, author names, copyright holder strings,
  and license text are never stored or copied into output records or diagnostics.
  Extra properties on caller objects are ignored.
- `complete`: whether the supplied observation set covers the full in-scope
  inventory.
- `provenance`: independently supplied `{ origin, tool, version }`.

Paths must be non-empty, trimmed, free of ASCII control characters, relative
POSIX paths with no leading or trailing slash, no backslashes, no Windows drive
prefix, no empty segments (`//`), and no `.` or `..` segments. Matching is exact
and case-sensitive on the full path, never by basename, so nested paths sharing a
basename remain distinct. Duplicate paths in either `inventory` or `observations`
are rejected.

Each inventory file receives one status:

- `covered`: observed with both `hasLicense` and `hasCopyright` true.
- `missing_license`: observed with `hasLicense` false and `hasCopyright` true.
- `missing_copyright`: observed with `hasLicense` true and `hasCopyright` false.
- `missing_license_and_copyright`: observed with both false, or unobserved when
  `complete` is `true`.
- `unobserved_incomplete`: unobserved when `complete` is `false`. The `missing`
  array stays empty so incomplete reports are never reported as confirmed missing
  declarations.

Observations whose paths are absent from `inventory` are counted in
`summary.outsideInventoryObservations` and reported with the bounded
`observation-outside-inventory` diagnostic without altering inventory counts or
applying implicit exclusions.

## Determinism, bounds, and provenance

Results sort `files` by code-unit path order and `diagnostics` by path then code,
producing identical output under arbitrary reordering of input arrays. Inputs are
snapshotted once (including array lengths and getter-backed fields) and never
mutated. Sparse arrays, non-safe lengths, and non-boolean flags throw
`ReuseCoverageError` with fixed messages that do not echo raw paths.

Limits are 10,000 inventory entries, 10,000 observations, 1,024 UTF-16 units per
path, 256 UTF-16 units per provenance tool or version, 1,000,000 total path
UTF-16 units, and 200 returned diagnostics. `summary` counts and
`totalDiagnostics` remain exact even when `diagnosticsTruncated` is `true`.

Only caller-asserted `executed` origin maps to `evidenceLevel: 'static_tool'`;
`caller_claimed` and `model_inferred` map to `'model_inferred'`. This is a
ceiling, not verification of execution. Provenance stays separate from per-file
records, and observations cannot promote themselves.

## Non-goals and open integration

This helper makes no legal compliance determination, licensing choice, or release
recommendation. Sandbox activation, pinned REUSE tool execution, manifest updates,
UI changes, and live provenance verification remain outside this offline
component and must be completed by runtime and tool-pack maintainers and reviewed
by the owner. See [offline license expression normalization](license-expression-normalization.md),
[PolicyAudit CI evidence](policy-audit-ci-evidence.md), and the
[illustrative manifest](policyaudit-manifest-example.md).
