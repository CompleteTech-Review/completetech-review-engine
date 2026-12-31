# ICU select and plural reachable combinations

`compareIcuSelectPluralCrossProduct` compares explicitly paired parsed ICU
`select` and nested `plural` or `selectordinal` arguments. Each requirement names
the message, normalized branch-qualified path to the select, both argument names,
and an explicit mapping from source plural categories to target categories.
Argument and branch ordering do not affect the comparison. The implementation
walks only observed branches and records reachable `(select selector, plural
selector)` pairs, so it does not construct a Cartesian product.

Category mappings are caller supplied. A source category without a nonempty
mapping makes the input unresolved and throws; no CLDR equivalence is inferred.
Exact numeric selectors such as `=0` are compared as exact selectors and do not
use category mappings. The `other` fallback is retained as its own observed
selector, even when a caller maps it to additional locale categories. Repeated
argument names are scoped by the caller's normalized selector path.

Inputs are already parsed observations. Malformed trees, duplicate branch labels,
and oversized traversals are rejected. Evidence is offline structural evidence
with a fixed `static_tool` ceiling; it does not parse ICU text, execute messages,
or establish runtime reachability or translation quality. Source and target
locations are copied into deterministic diagnostics.
