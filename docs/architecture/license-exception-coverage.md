# License exception text coverage

`assessLicenseExceptionCoverage` compares the exception identifiers in an existing
ScanCode license inventory with text entries supplied by the caller. Each text entry
has an exact, case-sensitive identifier and nonempty text. The caller also declares
whether that text inventory is complete. An absent entry is `missing` only for a
complete inventory; for an incomplete inventory it is `inventory-incomplete`. An
identifier that the normalizer did not recognize remains `unknown` even when the
text inventory is declared complete.

The function traverses each normalized `LicenseTree`, including `WITH` nodes under
`AND` and `OR`, and emits each exception once per exact package name and version.
Separate versions remain separate package rows. Texts that are not referenced by a
package do not affect results. Packages without a usable normalized tree retain their
ScanCode status (`unknown`, `unsupported`, `conflict` or `missing`) and have no
exception references. A package with a usable tree retains that scan status while
its recognized exception references are reported.

The result copies the ScanCode provenance and evidence level without raising the
normalizer's ceiling: only an input ScanCode result already marked `static_tool`
remains `static_tool`; caller-claimed or inferred provenance remains
`model_inferred`. This is text coverage evidence only. It does not retrieve or
verify text, assess license meaning, make legal judgments, or set policy. The caller
must establish that the reviewed texts and completeness declaration are suitable
for its use.

Reviewed text inventories are limited to 10,000 entries, 1,000,000 UTF-16 units per
text and 10,000,000 total text and identifier units. The ScanCode result is limited
to 2,000 package rows. Duplicate text identifiers and malformed entries are rejected.
