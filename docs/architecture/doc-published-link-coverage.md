# Published documentation link coverage

`validatePublishedInternalDocLinks` performs an offline static comparison using
complete, caller-extracted source and publication inventories. The caller must
set `publication.complete` to `true` and supply the complete published file list
and the retained source pages whose paths are unchanged. A retained page must
exist in both inventories. The helper does not run a site generator, read a
checkout, make network requests, infer URL rewrites or calculate heading slugs.

Links are first checked against the complete source inventory. A broken source
link is reported as `already-broken-source-link`, so it is not attributed to
publication. For retained pages, a source-valid link whose target is absent
from the complete published inventory is `excluded-file`. A target anchor
present in source but missing in the published anchor list is
`missing-published-anchor`. Omitted anchor data is `unknown-anchor-coverage`;
an empty list means known empty coverage. External links are ignored.

Callers can provide explicit source-to-published path mappings for remapped
files. Links to those targets are `remapped-path` and remain inconclusive; the
helper does not guess that a similarly named page is a rewrite. Diagnostics
retain source paths and line numbers, follow input link order, and contain no
destination text. File, link and anchor limits are inherited from
`validateInternalDocLinks`; retained pages and mappings are limited to 1,000
records, and duplicate scope or mapping records are rejected.

The result's `static_tool` evidence level describes this deterministic
comparison only. Callers remain responsible for extracting links and anchors,
authenticating repository and revision provenance, and establishing that both
inventories and the publication scope are complete.
