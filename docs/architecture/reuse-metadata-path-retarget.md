# REUSE metadata path retarget comparison

`compareReuseMetadataPathRetargets` is an internal offline comparison of explicit
REUSE file to metadata-source bindings. It joins exact normalized repository
relative POSIX file paths to explicit metadata source paths, then compares the
normalized SPDX expression associated with each retained file. A change in source
path alone is harmless metadata movement when the normalized expression is
equivalent. A changed expression is reported even when a file-specific source is
replaced by a shared source.

Inputs are caller supplied. Each side contains a file inventory, zero or more
bindings, declarations with one expression each, known license and exception
catalogs, provenance, and a completeness flag. Paths must be exact, nonempty,
repository relative POSIX paths without dot segments, backslashes, controls or
duplicates in the file inventory. File identity is the complete path, so equal
basenames in separate directories remain distinct. A binding names the file and
the exact metadata source; declarations are indexed by that source path.

Expressions are parsed by the shared `normalizeLicenseObservations` helper.
Associative AND and OR operands are flattened and sorted; operator distinctions
and WITH exception attachments are preserved. Reordered expressions with the same
normalized meaning compare unchanged. This is syntactic normalization within the
normalizer's supported subset, not general SPDX equivalence.

Only paths present in both inventories are compared. A retained file needs one
effective binding on each side and a uniquely normalized declaration at each
bound source. Multiple different bindings, conflicting declarations, unsupported
expressions, or missing bindings/declarations are recorded as per-file
inconclusive coverage. Identical repeated declarations at one source collapse to
one effective expression. An incomplete inventory makes its files ineligible for
attribution and adds a side diagnostic; the helper does not infer a retarget from
partial coverage. Files present on only one side contribute to `unmatchedCount`.

The result reports static provenance only when both supplied provenance origins
are `executed`. That assertion is a ceiling and is not verified here. This helper
does not read REUSE files, execute a scanner, establish that inventories or
catalogs are authoritative, interpret legal obligations, or set licensing policy.
Callers must establish input scope and provenance. Unsupported SPDX forms and
incomplete inventories remain unresolved for the caller.
