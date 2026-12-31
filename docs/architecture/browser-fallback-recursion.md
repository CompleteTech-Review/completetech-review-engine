# Browser fallback recursion

`checkBrowserFallbackRecursion` checks requested feature uses against a pinned
offline table for each exact browser and version. Each edge has a `from` feature,
a `to` feature and the declaration's `source` coordinates. Edges from the same
feature are alternatives in array order. Use [feature fallback paths](browser-feature-fallbacks.md)
for alternatives that require several features together.

The helper calls [checkBrowserSupport](browser-support-check.md) for both requests
and edge destinations. Results retain each primary diagnostic, including its source,
in first-seen target order and then request order. Repeated exact targets share one
analysis. A missing target list yields a null target. If supplied, `expectedTableRevision`
must match the table revision before any support or cycle conclusion is possible.

## Outcomes

Only known unsupported features lead to further edges. A supported primary ends
the search for that request. The helper considers every alternative before deciding
whether a loop blocks a request. Outcomes have the following precedence.

| Status        | Meaning                                                                                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `supported`   | The primary or a reachable alternative has unconditional support. `supportedFeature` identifies one such feature.                                                                                                             |
| `unresolved`  | A required lookup is uncertain. The result gives the feature and reason. Missing targets, tables, revisions or rows, conflicting rows, partial or unknown support, flagged support and pin mismatches can cause this outcome. |
| `cycle`       | The request reaches a closed cyclic component of known unsupported features. The result includes one `cycleWitness`.                                                                                                          |
| `unsupported` | Known unsupported alternatives run out without reaching a closed cycle.                                                                                                                                                       |

A closed component has no edge to a feature outside it. For example, with
`A → B → A`, an additional `B → C` makes the pair open. A supported C gives
both requests a supported exit. A missing row for C leaves both unresolved.
If C is unsupported with no fallback, both are unsupported. If C instead has
only a self-reference, the witness is `[C, C]`. An unrelated loop cannot affect
any of these results.

## Determinism and limits

Two iterative graph traversals identify reachable strongly connected components.
Processing exits first lets all requests share the same per-target results.
Within a component the helper examines features in code-unit order and each
feature's edges in declaration order, keeping the first equally ranked exit.
For a closed cycle it starts at the smallest feature, follows first edges until
a feature repeats, and drops the prefix before the loop. The witness repeats
its first feature at the end. It describes one declared cycle.

The checker accepts up to 1,000 requests, edges, targets and table entries each.
Both requests times targets and edges times targets are capped at 10,000 before
deduplication, counting an empty target list as one. The support checker's source,
identifier and flag limits apply. Invalid input throws `invalid normalized input`.
Graph work per target is linear in vertices and edges apart from sorting component
members. The helper never enumerates paths.

Callers must authenticate the table and bind complete declarations, targets and
source locations to the reviewed revision. This internal helper caps evidence at
`static_tool`. It does not extract declarations, resolve Browserslist queries,
fetch data, launch browsers or verify runtime fallback selection. Package exports,
Tier 0 sandbox integration and the UI are unchanged. Reverting the helper and
its tests requires no data migration.
