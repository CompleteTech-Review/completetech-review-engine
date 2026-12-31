# Documentation navigation depth growth

`compareDocNavigationDepthGrowth` compares two complete, caller-normalized internal
documentation link graphs. Each revision supplies a page inventory, stable page IDs,
page paths, explicit entry page IDs, and internal link edges by page ID. A page may
change paths between revisions while its stable ID remains the same. Every edge
endpoint and entry must refer to an inventoried page; duplicate identities, paths,
entries, or edges are rejected.

For each entry present in both revisions, the comparator calculates shortest hop
counts with breadth-first search. It reports a page only when it is reachable from
that entry in both revisions and its head path is longer. Witness paths contain the
stable IDs, and sorted adjacency makes equal length choices deterministic. Pages
that become unreachable are omitted for the existing orphan checks to handle.
Disconnected pages do not produce diagnostics. The result is capped at
`static_tool`; the helper does not extract Markdown links, verify graph
completeness or provenance, execute sandboxed checks, or change review policy.

Inputs are bounded to 1,000 pages, 1,000 entries, and 10,000 links per revision.
The total returned witness paths are capped at 20,000 page IDs. Each search stores
one distance and parent per reachable page, traverses each graph once per shared
entry, and reconstructs only returned paths. Use normalized complete graphs from a
trusted extractor and retain other checks for missing links, newly unreachable
pages, and link validity.
