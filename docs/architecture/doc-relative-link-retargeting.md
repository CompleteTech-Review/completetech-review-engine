# Offline relative documentation link retargeting

`detectDocRelativeLinkRetargeting` compares retained relative links across two
caller supplied documentation snapshots. It reports a link when the same
destination resolves to a different known document in the head snapshot, even
though the destination still exists. This catches a moved page whose former
relative destination is now occupied by another document.

## Input and identity

Each snapshot contains a complete repository file inventory and extracted
links. Every file has a caller assigned stable `documentId` and canonical,
case sensitive repository relative `path`. Every link has a stable `linkId`,
the stable identity and current path of its source document, its one based
source line, and its extracted destination. Stable identities must be unique
within each snapshot. The source identity must map to the supplied source path.

The snapshots are matched by `linkId`; a link is compared only when it exists
in both revisions with the same destination and source document identity. Link
text alone is not used as identity, so identical text in separate directories
remains independent. The head source path and line are retained in diagnostics
for `static_tool` attribution.

## Resolution and diagnostics

Relative paths resolve from each revision's source directory using the
conventions of `internal-doc-links`: queries before the first fragment are
ignored, paths are percent decoded once, parent segments are resolved, and
paths are matched case sensitively against the supplied file inventory. URI
schemes, protocol relative paths, invalid destinations, missing targets and
links with changed destination text are skipped. Fragments do not participate
in target identity; no fragment identity check is performed.

When a retained link resolves to a different existing document:

- `different-document` means the previous target remains at its old path, but
  the source move makes the unchanged relative destination land on another
  inventoried document.
- `target-moved` means the previous target's stable document identity remains
  in the head inventory at a different path, while another document occupies
  the relative destination.
- `inconclusive` means the previous target's identity is absent from the head
  inventory, so the comparison cannot establish whether it moved or was
  removed.

Diagnostics are sorted by `linkId`. Each result carries the head link's source
path and line, the resolved destination path, and stable document identities
when known. The helper returns `static_tool` evidence and performs no Markdown
parsing, filesystem access, redirect following, fragment comparison, network
request, or extraction authentication. Callers must supply complete inventories
and stable identities; incomplete or incorrect inputs can make conclusions
inconclusive or incorrect.

Inputs are bounded to 1,000 files and links per snapshot, 256 characters per
identity, 512 characters per path, and 2,048 characters per destination. Bad
records, duplicate identities or paths, and links whose source mapping does not
match are rejected with a generic `invalid normalized input` error.
