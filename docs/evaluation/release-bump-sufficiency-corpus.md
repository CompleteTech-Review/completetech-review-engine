# Release bump sufficiency evaluation corpus

`fixtures/evaluation/release-bump-sufficiency-corpus-v1/corpus.json` supplies
synthetic, caller-normalized release package mappings, export removals, required
release levels and Changesets declarations to `checkChangesetReleaseLevels`.
One package has a minor declaration that satisfies its minor type-value loss
but is insufficient for its major removed export. Another package has competing
patch and major declarations; the highest declaration satisfies both of its
removals. A third package has no declaration. The second case maps equivalent
removed `Client` exports to distinct release packages, leaving one insufficient
and the other missing a declaration, and separately retains an ambiguous mapping
diagnostic for an export package mapped to two release packages.

The replay matches complete diagnostics one to one against fixture labels,
including every removal identity and its reason. Across five expected
diagnostics, precision is 1 and recall is 1. Raising the first package's
declaration to major removes only that package's insufficient-bump diagnostic;
the missing declaration remains. A label mutation is scored as one spurious
result and one miss, so either a missed or extra label fails the replay.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/release-bump-sufficiency-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These scores describe only the listed synthetic normalized inputs. They do not
measure export or Changesets extraction, release policy, real packages, release
outcomes, a production threshold, an external corpus or the complete ReleaseGuard
agent. Release requirements are explicitly supplied by each fixture; actual
versions and release policy are unchanged.
