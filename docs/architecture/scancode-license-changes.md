# ScanCode license inventory changes

`compareScanCodeLicenseInventories` compares two results from
`reconcileScanCodeLicenseInventory`. It requires the same normalizer version and
ScanCode tool name and version. A versioned tool or normalizer mismatch throws,
so the comparison never interprets differences produced by incompatible parsers or
scanners.

Packages are matched by exact, case-sensitive name and version. Only exact package
identities present in both reviewed inventories are compared. A package added or
removed from the reviewed inventory does not imply a scan coverage change. When both
snapshots contain a normalized expression, a difference in normalized text is
reported as an expression change. Whitespace differences normalize away; grouping
and `WITH` exception changes remain visible. Duplicate identical scan rows have
already been collapsed by inventory reconciliation.

A previous normalized expression followed by missing, conflicting, unknown, or
unsupported evidence is reported as coverage loss, not an expression change. If the
earlier expression is not normalized, the pair cannot establish a match or a change.
New packages and improved coverage do not produce expression changes. Results are
sorted by package name and version and contain only package identities and normalized
expressions, plus the overall evidence level. The weaker evidence level from either
snapshot is preserved (`model_inferred` if either snapshot is model inferred).

This helper describes observed scanner output changes only. It does not approve a
license, interpret legal meaning, download data, execute ScanCode, or add SPDX syntax.
