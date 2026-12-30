# Offline ScanCode package license inventory reconciliation

`reconcileScanCodeLicenseInventory` connects caller-decoded ScanCode package license
rows to `normalizeLicenseObservations`. It accepts a bounded reviewed package
inventory (`name`, `version`), caller-decoded scan rows (`name`, `version`,
`detectedLicenseExpression`), and independently supplied tool provenance and SPDX
license/exception catalogs.

Rows are joined to reviewed packages on exact, case-sensitive `name` and `version`
using a length-prefixed key so multiple versions of a package are preserved without
conflating packages or colliding across boundaries. Unreviewed scan rows are excluded
from `packages` and counted in `summary.unmatchedScanRowCount`.

Each reviewed package receives one explicit status:

- `missing`: no scan row matched exact `(name, version)` (`missing-scan-coverage`).
- `conflict`: multiple distinct `detectedLicenseExpression` values matched exact
  `(name, version)` (`conflicting-expressions`); no expression is silently selected.
- `normalized`, `unknown`, or `unsupported`: delegated directly to
  `normalizeLicenseObservations`, preserving expression syntax, binary tree,
  parenthesization, unknown identifier diagnostics, and unsupported syntax diagnostics.

Exact duplicate scan rows for the same `(name, version, detectedLicenseExpression)`
are collapsed into one observation while reporting `scanRowCount` and
`duplicateRowCount`.

Inputs are snapshotted once before validation and reconciliation. The helper accepts
at most 2,000 reviewed packages, 2,000 scan rows, 10,000 entries per SPDX catalog,
1,024 UTF-16 units per name or version, 8,192 units per expression, and 1,000,000
total characters across reviewed packages and scan rows. Duplicate reviewed packages,
sparse arrays, invalid lengths, and malformed entries throw without mutating inputs.

## Offline limits

This is a pure offline seam with no I/O, network lookups, ScanCode execution, sandbox
invocation, source file inspection, license text extraction, policy verdict, or legal
advice. Extra fields on caller-decoded rows (such as source files, license texts, or
claimed provenance/evidence levels) are ignored and never copied into the result.

`evidenceLevel` and `provenance` come directly from `normalizeLicenseObservations`:
only caller-supplied `executed` origin maps to `static_tool`, while `caller_claimed`
and `model_inferred` stay `model_inferred`. Because this function does not execute or
attest a scan, callers must independently authorize the inventory and verify tool
provenance, execution, SPDX catalog completeness, and sandbox isolation.

Runtime and tool-pack maintainers must still integrate a pinned ScanCode producer in
the Tier 0 sandbox, verify execution and provenance, and wire compliance/policy
decisions outside this module. See
[offline license expression normalization](license-expression-normalization.md) and
[PolicyAudit CI evidence](policy-audit-ci-evidence.md).
