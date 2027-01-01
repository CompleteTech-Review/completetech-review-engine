# Offline Markdown footnote definition reachability regressions

`compareMarkdownFootnoteDefinitionReach` compares caller-extracted local
footnote uses and definitions across base and head snapshots to identify
retained footnote definitions that were reachable from an explicit body root in
base, become unreachable from all body roots in head, and still retain at least
one incoming definition reference in head.

When either inventory is declared incomplete (`complete: false`), or when the
bounded traversal limit is exceeded, the helper returns
`status: 'inconclusive'` with no diagnostics.

Body references have no `owner`. Every reference inside a definition must carry
an explicit `owner` containing that definition's document path and normalized
label; the helper never guesses ownership from source lines or Markdown layout.

Definitions resolve using the conventions of `resolveMarkdownReferences`:
callers provide renderer-normalized labels, matching is exact after that
normalization, and definitions are scoped to the exact document path. A
definition label is traversable only when exactly one definition matches. A
reference edge is traversable only when both owner and target are unique.
Duplicate/ambiguous definitions cannot establish a definite reachability loss.

Each reported definition includes its incoming resolved reference count in
head, the stable body root `occurrenceId` that reached it in base, and a
deterministic `priorWitness` path from that body root. Definitions belonging to
a disconnected self-referencing or mutually referencing cycle component in head
are reported as `disconnected-cycle-definition`; disconnected definitions that
still have incoming references without participating in a cycle (such as an
acyclic tail) are reported as `disconnected-referenced-definition`. Cycles that
remain reachable from any body root in head produce no reachability diagnostic.

Snapshots allow at most 1,000 uses and definitions, and traversal is bounded
to 1,000 visits. Paths, labels, positive source lines and unique occurrence IDs
are validated. This helper does not parse or render Markdown, fetch links, or
modify cycle diagnostics. Its `static_tool` evidence level describes only this
offline analysis.
