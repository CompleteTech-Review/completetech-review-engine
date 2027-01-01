# Internal documentation fragment case drift

`compareDocFragmentCaseDrift` compares two caller-extracted snapshots of
internal Markdown links and renderer-produced anchor IDs. It reports a
case-only candidate only when the same link occurrence resolved to the same
document and fragment in both revisions, the exact fragment existed in the
base inventory, and the exact fragment is missing from the head inventory.
One matching head anchor produces a `suggested-match`; multiple matching IDs
produce `ambiguous`. Neither result changes the link destination.

Each snapshot contains a complete file inventory and extracted links. File
paths are repository-relative POSIX paths. Link occurrences need a stable,
unique caller-provided ID across revisions, a source path present in that
snapshot, a positive source line, and the original destination string. A file's
`anchors` are the exact IDs observed from its renderer. Omit `anchors` only
when extraction was unavailable; an empty array means extraction completed and
found no anchors. The helper applies the same path, text, file, link, and anchor
count bounds as `validateInternalDocLinks`.

The comparison uses the internal relative link path and percent-decoded
fragment resolution rules. It does not fetch URLs, run a Markdown renderer,
generate renderer slugs, infer renamed files, or rewrite destinations. Only
ASCII letters are folded for candidate matching; punctuation, Unicode case,
and renderer suffix conventions are left untouched. A candidate is scoped to
the exact resolved target document, so an anchor on another page cannot match.
Unavailable head anchor extraction is `inconclusive`. Missing targets, links
that were not valid in the base revision, changed targets or fragments, and
fragments without a case-only candidate are omitted because they do not meet
the case-drift criteria.

This is offline static evidence based on the caller's inventory. The helper
cannot establish that extraction was complete or that the renderer used by the
caller matches production; the caller owns those provenance checks.
