# RaceWatch lock order inversion check

`findLockOrderInversions` is an internal, bounded Tier 0 helper for RaceWatch. It
accepts normalized observations containing an actor, the held and next lock, and
a repository relative path and line. Callers supply canonical lock identities;
the helper compares those strings as-is and does not inspect source code.

The helper reports a pair only when it sees both acquisition directions across
distinct actors. Each finding includes one deterministic representative location
for each direction. Exact repeated observations are deduplicated, and findings
are sorted by the two canonical lock identities. The inventory is limited to
2,000 observations, lock and actor identities of 256 characters, and paths of
1,024 characters. Paths must be relative, slash separated, and contain no empty,
`.` or `..` segments.

All results and findings carry `model_inferred`, so they remain advisory under
the RaceWatch rubric. An incomplete inventory is labeled incomplete; a complete
inventory with no finding says that no inversion was observed. Neither result
proves the absence or presence of a deadlock. This helper does not run a
detector, inspect source, perform general concurrency analysis, or change
sandbox execution.
