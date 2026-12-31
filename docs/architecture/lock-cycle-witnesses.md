# RaceWatch lock cycle witnesses

`findLockCycleWitnesses` is an internal, bounded Tier 0 helper for RaceWatch
that extends the two-lock inversion check in `lock-order-inversions.ts`. It
accepts normalized `LockOrderObservation` entries containing an actor, held and
next lock identities, and a repository-relative path and line.

The helper builds a deduplicated directed lock-order graph from caller-supplied
canonical lock identities and computes strongly connected components with an
iterative Tarjan pass. Components with fewer than three distinct locks are
ignored, as are components with no simple directed cycle of length three or
more.

For each qualifying component, it runs a bounded breadth-first search to return
one deterministic directed witness cycle without enumerating every simple cycle.
Each witness reports the sorted `componentLocks`, the ordered `cycleLocks`, and
the actual closing `edges` with their representative actor and source location.
Cycles supported solely by one actor are suppressed as concurrency evidence; when
an edge has observations from multiple actors, the helper diversifies edge
selection so the returned witness demonstrates distinct actors. The search continues
after rejecting a single-actor cycle, but considers only one shortest path per
starting edge. If rejected cycles leave a component without a witness, the summary
reports that other qualifying cycles may have been missed.

Inputs are limited to 2,000 observations, identities of 256 characters, and
relative slash-separated paths of 1,024 characters with no empty, `.` or `..`
segments. Traversal is bounded by an internal step budget of 250,000 steps; if
reached, `truncated` is set to `true` and the summary notes that candidate
witnesses may be partial.

All results and findings carry `evidenceLevel: 'model_inferred'` and remain
advisory review candidates. An incomplete inventory is labeled incomplete, and
no result claims a reproduced deadlock. This helper does not inspect source
code, execute external tools, or change package barrel exports.
