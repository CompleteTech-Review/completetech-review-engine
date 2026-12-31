# Internal documentation route collisions

`detectDocRouteCollisions` compares caller supplied before and after snapshots of
published routes, redirects, renderer anchors, and extracted internal links. A
route is ambiguous when multiple distinct source files map to that exact route.
This includes a direct page and a directory index when both are explicitly
present in the route inventory. Routes are compared exactly; shared basenames do
not create collisions.

Links resolve relative to the exact renderer supplied source route. Redirects
use the same bounded relative destination, fragment and hop conventions as the
internal Markdown redirect checker. Once a link reaches an ambiguous route, its
fragment does not select a candidate: every candidate file is returned in
stable lexical order along with the referring source path and line. A collision
is reported only when that route was not ambiguous at the corresponding route
in the before snapshot. Removed collisions therefore produce no new ambiguity
diagnostic.

An incomplete after inventory reports a linked route that has no listed
candidate as `unresolved-inventory`. Inputs are bounded and malformed file,
route, redirect and link records are rejected. The helper consumes extracted
links and exact route inventories only. It does not parse Markdown, infer
hosting rewrites, fetch URLs, establish inventory provenance or claim that a
live site was checked. The caller remains responsible for snapshot completeness
and authentication.
