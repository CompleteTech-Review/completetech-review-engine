# Offline entrypoint-specific import loss

`compareEntrypointSpecificImportLoss` compares two complete caller-normalized
direct import inventories and an independently supplied stable set of entry
points. It reports each retained module that was reachable from a particular
entry point in `base` but is not reachable from that same entry point in `head`.
The same module may be reported for one entry point and omitted for another
entry point that still reaches it.

Module identities use case-sensitive safe relative identifiers of at most 512
characters, with no empty, `.` or `..` path segments. Each import target must
have a module record in its snapshot, and every declared entry point must exist
in both snapshots. Each snapshot is limited to 1,000 modules and 10,000 import
entries, including duplicates. The entry set is limited to 1,000 entries,
including duplicates. Duplicate edges and entry points are collapsed. Invalid,
sparse, incomplete, unsafe, duplicate-module, or oversized inputs fail with the
fixed error `invalid normalized input` without echoing input data.

Entry points and outgoing edges are traversed in sorted code-unit order with
breadth-first search. Results are sorted by entry point and module. Each loss
contains a shortest deterministic prior path and the first edge on that path
that is absent from `head`, including an edge into a deleted intermediate
module. Cycles and self-imports are handled without repeated visits. The
aggregate number of nodes visited across prior and current traversals is capped
at 100,000, and output is capped at 100,000 entry/module pairs. Exceeding either
cap rejects the analysis instead of returning partial findings. This bounds
work and output when many roots share large subgraphs.

This is static graph evidence only. Losing a path from an entry point does not
prove dead code, runtime behavior, or whether dynamic loading, framework
conventions, generated imports, or external consumers provide another path. The
helper does not parse or execute repository code and does not verify provenance
or graph completeness. Trusted integration code must authenticate the source,
snapshots, completeness, entry set, and tool execution before assigning
evidence. The result's `static_tool` evidence ceiling does not establish those
facts.
