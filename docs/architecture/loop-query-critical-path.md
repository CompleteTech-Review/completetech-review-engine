# Loop query critical path

`compareLoopQueryCriticalPath` estimates the minimum sequential query rounds
forced by explicit batch dependencies inside a loop. For example, two independent
one-query batches can finish in one round. If `prices` must wait for `items`,
the same two queries require two rounds. The witness is `['items', 'prices']`.

## Caller contract

Supply `before` and `after` snapshots with a `complete` flag and a list of
`batches`. The caller selects comparable loop work for each stable
`functionIdentity` and gives each batch a stable `siteIdentity` within that
function. A batch declares its own sequential `rounds` and the sites that must
finish before it starts in `dependsOn`. An empty list identifies a root.
Use `null` for an unknown count or dependency list.

Each snapshot allows up to 10,000 batches and 10,000 dependency references in
total. Identities must be nonempty, trimmed strings of at most 512 UTF-16 code
units without ASCII control characters. Malformed or oversized inventories,
duplicate sites within a function, repeated prerequisites within a batch and
counts outside the nonnegative safe integers are rejected.

An incomplete snapshot, unknown input, missing prerequisite in the same
function, cycle or unsafe path sum makes the whole comparison `inconclusive`.
This includes disconnected components and functions present in only one
revision. No partial increases accompany the inconclusive diagnostic.

## Comparing paths

Independent work can overlap. A join waits for the last prerequisite to finish,
so only the largest sum of rounds along a dependency path determines the bound.
Zero-round batches preserve ordering. Adding work to a shorter branch has no
effect until the branch exceeds the previous maximum.

The helper walks from leaves to roots, adding each batch's rounds to its
longest downstream path. It records one successor per batch. On equal sums it
chooses the smallest successor identity, applying the same rule to tied roots.
This yields the lexicographically first root-to-leaf witness in UTF-16 code
unit order regardless of input order. Each graph takes linear time and space
in its batches and references, without recursion or enumerating paths.

Only functions present in both revisions are compared. Their batches and
dependencies may change. Each strict increase produces one
`critical-path-rounds-increased` diagnostic with both `minimumRounds` values and
ordered site paths. Diagnostics are sorted by function identity.

All results are `model_inferred`. This internal offline helper relies on the
caller's identities, dependencies and round counts. It does not inspect or
execute queries, model [pool contention](loop-query-pool-waves.md), measure
latency or issue runtime decisions.
