# i18next nesting depth analysis

`analyzeI18nextNestingDepth` compares two caller supplied snapshots of a normalized
i18next nesting graph. Key identity is the tuple of locale, namespace, and key
path segments. Path segments are kept as segments, so a segment containing a dot
does not collide with multiple segments. The caller supplies `maxDepth`; this
analyzer assumes no i18next runtime default.

For each key retained in both snapshots, the analyzer compares the longest
resolved path starting at that key. Nesting depth counts edges: a key with no
resolved references has depth zero, and a chain with `n` references has depth
`n`. Equality with `maxDepth` is within the limit. A finding is emitted only
when the prior depth was within the limit and the new depth exceeds it. Its
witness lists the root through the terminal key. Shared subgraphs are evaluated
from each root independently, and normalized locale identity keeps locales
isolated.

Dynamic references and static references whose target is absent make the
source and every root that can reach it uncertain. Cycles make their members
and every root that can reach them uncertain. Incomplete inventories mark all
retained roots uncertain. These rules are applied independently to both
snapshots; an uncertain root cannot produce a newly over-limit finding, while
other complete roots remain eligible. Acyclic longest paths are calculated in
topological order without recursion. Results are deterministic and carry
`evidenceLevel: 'static_tool'`; they do not execute translations, resolve
i18next options, or claim runtime behavior.

Inputs are bounded by `I18NEXT_NESTING_DEPTH_LIMITS`. Malformed input and
resource-limit violations throw.
