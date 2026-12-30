# Dependency manifest move candidates

`assessDependencyManifestMoves` consumes one `NormalizedDependencyReviewDelta`, so its evidence is already bound to the caller's repository and base/head revisions and retains the dependency review source attribution. It groups rows by exact ecosystem, package name, version and source. A single removed row and a single added row in distinct manifest paths produce a move candidate. Path order and result order are deterministic.

Rows that do not make a unique move remain in `removals` and `additions`. A group with observations on both sides and more than one row on either side is returned in `ambiguous`, including the sorted manifest paths; its rows also remain in their respective additions and removals. A removed and added row for the same path do not form a move.

When `complete` is false, the helper reports no moves or ambiguous groups. It preserves every observed row as an addition or removal because a partial inventory cannot establish a move or rule one out. Exact duplicate observations are collapsed by the dependency review normalizer before assessment.

This is static evidence attribution only. It does not parse a provider payload, query GitHub, install packages, look up vulnerabilities, or establish that a dependency scanner ran. It does not change package exports or claim live behavior.
