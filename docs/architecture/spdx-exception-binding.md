# SPDX exception binding comparison

`compareSpdxExceptionBindings` is an internal, deterministic helper in
`@ctr/evidence`. It compares file-attributed SPDX observations from two
inventories and reports changes in counted `(license, exception)` pairs. Each
reported row contains the file attribution, pair, and its before and after
counts. It makes no legal, compatibility, or policy determination.

The helper delegates parsing, identifier validation, and inventory validation to
[`normalizeLicenseObservations`](license-expression-normalization.md). Its
supported expression syntax and limits are therefore the same: uppercase `AND`,
`OR`, and `WITH`; caller-supplied license and exception catalogs; at most 512
tokens and 32 nested parentheses; and the normalizer's observation and text
bounds. Unsupported expressions and unknown identifiers make their file
inconclusive.

For each file present on both sides, the helper counts every license occurrence,
every exception occurrence, and every attached pair. Repeated terms retain their
multiplicity. `AND` and `OR` groups are traversed recursively as parsed, without
changing pair attachments; operand order and formatting do not affect the
counts. A pair change is reported only when the per-file license and exception
multisets match exactly. This detects exceptions trading licenses while
distinguishing that case from an exception that was simply removed or added.

Multiple observations for one file are accepted when their counted license,
exception, and pair inventories match. Conflicting or unsupported observations
make that file inconclusive.
Files present on only one side are also inconclusive because no before/after
binding comparison can be attributed to them. The helper performs no I/O, uses
no external license data, and does not establish that a caller's provenance or
catalogs are authoritative.
