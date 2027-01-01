# Offline documentation link breakage impact

`summarizeDocLinkBreakageImpact` builds a bounded internal summary over
`compareInternalDocLinkRegressions` using caller-supplied canonical target
identities for each link occurrence.

It validates `base` and `head` through the existing link regression comparison
and preserves its `static_tool` evidence level and diagnostic classification
policy. For each entry in `targets`, the occurrence ID must be unique and bound
to an entry in `head.links`. Duplicate, unbound, or invalid target mappings fail
with the same generic `invalid normalized input` error.

Newly introduced `missing-file` and `missing-anchor` diagnostics are grouped by
canonical target:

- `missing-file` groups by `(code, targetPath)`.
- `missing-anchor` requires a non-empty `fragment` and groups by
  `(code, targetPath, fragment)`.

Each group reports:

- `occurrenceCount`: total newly broken references to the target (repeated links
  from the same source document are counted individually).
- `affectedDocumentCount` and `affectedDocuments`: distinct head source paths
  that contain at least one newly broken reference to the target.
- `occurrences`: exact head `sourcePath`, `line`, and `occurrenceId`.

Pre-existing diagnostics, inconclusive diagnostics (such as unknown anchor
inventories), and any other new diagnostics (such as `invalid-destination`) are
returned in separate sorted arrays. Groups, affected documents, and occurrences
are sorted deterministically so shuffled inputs yield identical output.

The helper is offline and bounded by the same limits as the internal link
validator (`1000` links/targets, `256` character IDs, `512` character paths,
`2048` character fragments). It does not fetch destinations, parse Markdown,
invent routing conventions, or change publication behaviour.
