# Offline documentation redirect cycle impact

`compareDocRedirectCycleImpact` compares two caller-normalized documentation
revisions and reports retained internal links that reach a redirect cycle in the
head revision. It delegates input validation and cycle classification to
`resolveMarkdownRedirectChains`, including its 16 redirect hop limit. A link is
retained when its source path, line and normalized destination match in both
revisions. The source route may differ, so the head route and redirect chain are
resolved independently.

Each cycle is identified by its lexicographically canonical rotation of route
names. A finding is `new-cycle` when that redirect cycle did not exist in the base
redirect map; it is `new-callers` when the cycle existed but the retained callers
now reach it. Each caller preserves its source path, line, source route and
destination, with an `entryChain` from its immediate target through the first
route in the cycle. Since routes have at most one redirect, this is the unique
shortest entry chain. Results and callers are sorted deterministically.

Both revisions must declare complete route inventories. An incomplete revision
returns `complete: false` and no cycle findings, because missing routes can make
an apparent terminal target or cycle inconclusive. Inputs are bounded by the
resolver's limits of 1,000 files, routes, redirects and links; malformed inputs
fail with a fixed error. Inputs are not modified.

The result carries a `static_tool` evidence ceiling. It consumes normalized
records only and does not establish extraction provenance, route-map accuracy or
revision identity. It performs no HTTP requests, filesystem traversal or runtime
activation. Callers remain responsible for authenticating both complete
inventories and binding them to the intended revisions.
