# Loop query parameter reuse

`compareLoopQueryParameterReuse` compares complete, caller-normalized snapshots
of retained query sites. It reports the particular enclosing loop whose identity
was present in at least one argument's dependency set before and absent from every
argument's dependency set after. Stable function, site, query, argument and loop
identities let it retain findings when source locations move.

## Supported input

Each site supplies a stable caller-owned query identity, an explicit read-only
claim, read safety (`isolated`, `may-intervene`, or `unknown`), loop identities
and finite upper bounds, and one dependency set per normalized argument. The
caller must provide complete site inventories and dependency evidence. The
comparator accepts at most 10,000 sites, 256 enclosing loops per site and 512
arguments per site. Identity strings and source paths have bounded lengths and
are validated before comparison.

Only retained sites with the same query identity and same argument identities
are compared. A finding requires at least one argument to have depended on the loop
before and none to depend on it after, a read-only query, isolated read safety,
and a loop upper bound greater than one in both snapshots. A remaining argument
dependency suppresses that loop's finding. Loops that may run at most once are
suppressed. Unknown bounds or missing purity, dependency or read-safety evidence
make the comparison inconclusive. Reads that may observe intervening writes are
suppressed.

## Evidence boundaries

Results are deterministic and `model_inferred`. The comparator does not parse or
execute source, infer SQL semantics, establish that caller identities are
correct, or verify purity and write isolation. It does not recommend caching.
The caller must derive normalized dependencies and bounds using its own bounded
offline analysis and treat uncertain inputs as unknown or incomplete.
