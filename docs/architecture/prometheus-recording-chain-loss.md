# Prometheus recording dependency chain loss

`comparePrometheusRecordingChainLoss` compares complete caller-normalized rule
inventories. Each alert or recording rule has a full identity
`(ruleset, group, kind, name)`, a source location, and caller-resolved
dependencies. A local dependency names the full recording identity it resolves
to; an external dependency identifies a supplied time series and is never
traversed. Expressions are not accepted or parsed.

The helper considers only alerts retained under the same full identity. It
follows current local dependency edges that were also present as resolved local
edges in the base inventory. A loss is reported only when the path reaches an
identity that had exactly one base producer and has no head declaration. Thus a
replacement producer is followed when the caller resolves the current edge to
its identity, and an alert that no longer uses a dependency is not reported.
Cycles stop traversal. If an identity has multiple declarations at the head, it
is reported as ambiguous rather than treated as missing. When multiple paths
reach a missing output for one alert, the shortest path is returned; ties use
lexical series and identity ordering. Results and source locations are sorted
for deterministic attribution.

Each finding includes the retained alert location, its chain of local recording
rules, the missing output name, and sorted source locations covering the alert,
chain and prior producer. The `static_tool` evidence ceiling describes an
offline comparison only. The caller supplies resolution and source attribution;
this helper does not verify either, establish inventory completeness, parse or
evaluate PromQL, check runtime availability, or predict whether an alert fires.

Complete inventories are limited to 10,000 declarations and 50,000 dependency
edges per inventory. Names are at most 512 characters and use the adjacent
Prometheus name grammar. Relative source paths are limited to 1,024 characters;
line numbers are positive safe integers. Duplicate declarations at the same
identity and source location, duplicate identical dependencies, malformed
identities, and invalid edges are rejected. `omitted` or `parse_failed`
inventories yield `status: incomplete` and no findings.
