# Loop query nested multiplicity

The internal evidence helper compares caller-normalized query sites across two revisions. A site is matched by stable function, query, and data source identities. Each site carries its complete enclosing loop ancestry in outermost-to-innermost order, an explicit non-negative upper bound for each ancestor, and a bounded number of calls per iteration.

For a matched site, the estimate is the calls per iteration multiplied by the bounds in that site's ancestry. Sibling loops remain separate because only loops listed on that query site's own ancestry are multiplied. A zero bound is a known zero-trip loop; `null` means the bound or per-iteration call count is unavailable. Missing facts, incomplete snapshots, or unsafe integer products produce an inconclusive result. Reordering site records has no effect; ancestry order is preserved as part of the reported evidence.

Diagnostics report increases with before and after totals and both loop ancestries. The comparator is offline and internal, and evidence remains capped at `model_inferred`. These are bounded estimates, not observed database activity. The supported subset does not claim latency, execute sandboxed code, change policy, or perform live integration. Callers are responsible for supplying stable identities, complete ancestry, and defensible bounds.
