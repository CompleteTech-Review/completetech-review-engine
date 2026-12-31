# Release entry-point target corpus v1

The six fictional cases in `fixtures/evaluation/release-entry-target-corpus-v1/corpus.json`
exercise `checkReleaseEntryPointTargets` against declared targets and represented
packed-file inventories. Literal expected records are authored in the fixture and
matched one to one by package, subpath, condition, normalized target path, and
declaration status. Cases cover a retained export declaration whose artifact is
absent, a missing type file beside a present runtime file, one path shared by two
subpaths, the same relative path in another package, a corrected package, and an
incomplete inventory. Reversing target and file order must preserve the full result.

Run the matching suite from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/release-entry-target-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Measured on this fixture: 5 true positives, 0 false positives, and 0 misses;
precision is 1.00 (5 / 5) and recall is 1.00 (5 / 5). The incomplete-inventory
case is inconclusive and produces no missing-target claim. It is excluded from
the measured positive-label denominator because the represented file inventory
cannot establish artifact presence or absence. A deliberately perturbed condition
label scores one false positive and one miss; repeated actual records cannot
consume a label more than once.

These are fixture scores for this bounded helper, not estimates of real-world
ReleaseGuard quality. The suite does not build packages, resolve dependencies,
inspect package manifests, publish releases, evaluate the whole specialist, or
establish inventory completeness. Real package artifact collection, broad release
corpora, quality floors, and CI policy remain unavailable here and require their
respective owners; this note does not set or change a floor or gate.
