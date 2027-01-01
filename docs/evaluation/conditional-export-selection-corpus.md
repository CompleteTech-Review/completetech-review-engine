# Conditional export selection corpus

`conditional-export-selection-corpus-v1` is a fictional, versioned local replay
for `compareReleaseConditionOrderChange`. The six cases exercise consumer
profiles against one ordered package subpath with `default` first, in the
middle, and last. They include unaffected control profiles, named conditions
that resolve to one shared file, and an explicit two-condition profile that
shows condition-list order remains meaningful. The replay supplies static
snapshots directly and does not load packages.

The expected switch identities are hand-labeled independently in the fixture
by profile, before selection, and after selection. Vitest checks exact case
coverage, matches every complete switch one to one, and repeats comparisons
with consumer profiles reversed to check profile-order independence. It
corrupts a selected target label and verifies that the scorer counts one extra
and one miss. Missing packed targets, unresolved nesting, and partial
inventories are marked unavailable and cannot establish a switch.

Local replay:

```bash
pnpm --filter @ctr/evidence exec vitest run test/conditional-export-selection-corpus.test.ts --maxWorkers=1
```

On the three complete cases, six labeled switches produce 6 true positives,
0 false positives, and 0 misses: local precision is 6 / 6 = 1.00 and local
recall is 6 / 6 = 1.00. The other three cases are unavailable and excluded
from both denominators. Corrupting one label in the first case produces 1 true
positive, 1 false positive, and 1 miss in that two-switch sample. These are synthetic
fixture measurements, not repository-wide performance or a quality floor.
External evaluations, production code, and quality floors are unchanged.
