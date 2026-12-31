# Offline documentation navigation return paths

`compareDocNavigationReturnPaths` compares caller-declared guide roots, page
section identities, and resolved internal link edges from two revisions. It
groups pages by section when a page was reachable from a guide root and could
return to a guide root before, remains reachable from a guide root now, and no
longer has any internal route back. Each group includes a deterministic example
of the former shortest return path.

The caller must supply a complete page inventory and complete resolved link
inventory for each revision. If either completeness flag is false, the helper
returns no findings because a missing edge could change the reachability result.
Guide roots and section identities are caller declarations; this checker does
not infer section boundaries, crawl external sites, or synthesize navigation
from a sidebar or generated navigation source that the caller did not provide.
Links are already-resolved page-to-page edges, so query strings and fragments
do not affect reachability. Same-page fragment links cannot serve as return
routes.

The helper bounds each root set, page inventory, and link inventory at 1,000
items. Reverse reachability is traversed once for each revision's whole bounded
guide-root set; it handles cycles without treating an isolated cycle as a route
to a guide. The `static_tool` evidence level describes this offline graph check
only. It does not establish that the supplied links or generated navigation are
accurate, deployed, or visible to a reader.
