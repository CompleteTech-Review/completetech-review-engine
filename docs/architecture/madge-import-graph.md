# Madge import graph adapter

`normalizeMadgeImportGraph` accepts a decoded Madge adjacency map and caller
metadata: the pinned Madge version, a full repository revision, and an explicit
completion flag. It does not launch Madge, resolve imports, or establish that the
caller actually ran the stated tool. A complete extraction is required. Every
import target must also appear as a map key; keys with empty arrays represent
known isolated modules, while absent target keys mean the graph is unresolved and
are rejected.

Repository-relative module identifiers use safe slash-separated path segments.
The adapter accepts at most 1,000 keys and 10,000 import entries, including
repeated edges. It sorts module records and leaves duplicate-edge collapse to
`compareImportCycles`. The existing comparator remains the sole cycle algorithm
and continues to return the `static_tool` evidence ceiling. The adapter preserves
the supplied version and revision alongside `source: static_tool` for attribution.

The caller remains responsible for authenticating provenance and ensuring that
both decoded maps represent the intended repository revisions. No Madge process,
live repository, or CI execution is part of this offline adapter.
