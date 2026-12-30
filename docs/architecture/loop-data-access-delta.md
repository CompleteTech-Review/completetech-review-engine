# Loop data access delta

`compareLoopDataAccess` compares two caller-normalized inventories of data access
sites. Each site carries a stable function identity and a stable site identity,
display name, source path and line, and multiplicity (`unknown`, `single`, or
`repeated`). The caller is responsible for supplying stable identities and for
marking an inventory complete only when it has a full revision snapshot.

For complete snapshots, the comparator reports a new repeated site, a known
single site that became repeated, and a repeated site that became single. Unknown
multiplicity does not support a repetition conclusion. Incomplete input returns
an inconclusive diagnostic without comparing partial contents. Duplicate site
identities within a function and inconsistent names for one function identity
are rejected, as are malformed paths and inventories above 10,000 sites.

Results retain the current source location and the prior location when available.
Every result remains `model_inferred`: this comparison performs no query
execution, profiling, latency estimation, or automatic blocking decision.
