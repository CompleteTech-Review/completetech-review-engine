# Offline Markdown redirect chains

`resolveMarkdownRedirectChains` checks caller-extracted internal links against an
exact, normalized route inventory, a renderer-known route-to-file map, and
caller-supplied redirect entries. Route and file paths are repository-relative,
case-sensitive slash-separated paths. Each link supplies its source route as well
as its source file path, so links from files served at multiple routes can be
resolved in the correct context. The caller must associate each link with its
actual source route, including when the route inventory is incomplete. Link and
redirect destinations resolve relative to their source route with the same query,
percent-decoding, and fragment handling used by `validateInternalDocLinks`.

Redirects are followed in order with a maximum of 16 hops. Repeated routes report
a cycle; multiple entries for a route report a conflict. A terminal route absent
from a complete inventory is dangling, while absence from an incomplete inventory
is unresolved. Redirect fragments replace the effective fragment when present;
otherwise the preceding fragment is retained. The final renderer-known file's
decoded fragment is checked against its anchors, using the same distinction
between missing anchors and unavailable anchor metadata as `validateInternalDocLinks`.

The helper accepts at most 1,000 files, routes, redirects and links. Its result
contains only a fixed diagnostic code and the source path and line. Its
`static_tool` evidence level describes the offline checker only. The caller must
authenticate extraction and provide trustworthy complete inventories; this code
does not infer hosting rules, crawl external links, inspect a repository, or
establish that a supplied route is deployed.
