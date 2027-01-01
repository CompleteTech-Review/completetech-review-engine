# Repeated ICU select paths

`findIcuRepeatedSelectPaths` checks one already parsed FormatJS observation for
nested `select` branches that cannot be reached because an enclosing branch has
already constrained the same argument. It is an internal offline helper using
`static_tool` evidence. Diagnostics include a stable root to branch path and the
message location, with no translated text.

An explicit `select` branch fixes that argument to its exact label. Its `other`
branch excludes the explicit labels on that selector. These exact values and
exclusions are copied into nested sibling scopes, so a contradiction is reported
at the first impossible branch and that subtree is not traversed. Different
argument names and sibling branches keep independent constraints. Plural and
ordinal branches are traversed so enclosing constraints remain in scope, but
their labels are not interpreted and no plural category is inferred.

The helper consumes the existing bounded observation shape and does not parse ICU
text or accept call-site values. Unsupported argument trees and unavailable parse
results are inconclusive. Branch paths use `kind:name=label` components, preserving
labels exactly. Evidence does not establish runtime formatting behavior.
