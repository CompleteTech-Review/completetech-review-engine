# ReleaseGuard executable name conflicts corpus v1

The six synthetic PRs in
`fixtures/evaluation/executable-name-conflicts-v1/corpus.json` exercise the
internal [bin name comparator](../architecture/release-bin-name-collisions.md)
through `compareReleaseBinNameCollisions`. Each case supplies before and after
inventories, explicit consumer groups and an independently written expected result.

- A second package exports `deploy` in the release group. A third package with
  the same command belongs only to preview. A separate clean case splits the two
  competing packages across groups.
- A target edit produces a target change for a sole provider. With two existing
  providers the same edit leaves a persistent collision. Renaming one command
  removes the collision.
- A third provider of `pack` creates new competition in the extended group while
  the original pair still compete in the basic group.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/executable-name-conflicts-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Vitest compares the entire result for each PR, including empty lists, diagnostics
and target changes. Only collision records enter the scores. A match requires the
same case ID, category, consumer, command, complete ordered provider lists before
and after (including normalized paths), added package names and evidence level.
Each expected record can match once. Repeated predictions count as extras.

| Category             | True positives | False positives | Misses | Precision | Recall |
| -------------------- | -------------: | --------------: | -----: | --------: | -----: |
| New competition      |              2 |               0 |      0 |      1.00 |   1.00 |
| Persistent ambiguity |              2 |               0 |      0 |      1.00 |   1.00 |

In the negative control, replacing one incumbent with the preview package in
the expected after list leaves the group, command and provider count unchanged.
New competition then scores one match, one extra and one miss, with precision
and recall both 0.50.

These measurements cover only the supplied complete inventories. The test does
not extract manifests, verify installations, determine which executable runs or
evaluate the full ReleaseGuard agent. The external evaluation corpus, owner-set
quality floors and regression gates remain unchanged.
