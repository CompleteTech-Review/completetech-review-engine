# Markdown reference use kind drift

`compareMarkdownReferenceKinds` compares caller-extracted reference uses and
definitions in two document revisions. Each use has a normalized label, source
path, line and explicit `image` or `link` kind. The helper delegates definition
resolution to `resolveMarkdownReferences` independently for each revision;
ambiguous and unresolved uses are excluded.

Successfully resolved local destinations are canonicalized relative to the
source document. Occurrences are paired by source document, canonical
destination and their source-order ordinal. This identity survives line moves
and label changes and allows a reused definition to report a change at only one
use. Findings include the old and new kind and source line. Inputs and findings
are bounded to 1,000 uses and 1,000 definitions per revision, with deterministic
sorting. Invalid normalized input is rejected with a generic error.

The supported destination subset is repository-relative local paths, optional
queries and fragments, percent-encoded path segments and `.` or `..` segments
that remain inside the repository. External URLs and invalid or escaping paths
do not produce findings. The helper does not validate alt text, report
destination retargeting, check file existence, or make live URL requests. Its
offline evidence ceiling is `static_tool`; callers remain responsible for
extraction completeness, authorization and provenance.
