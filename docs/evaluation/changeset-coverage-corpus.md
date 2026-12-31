# Changeset package coverage corpus v1

The fictional cases in
`fixtures/evaluation/changeset-coverage-corpus-v1/corpus.json` evaluate how
ReleaseGuard projects verified Changesets package declarations onto public export
removals. They cover multiple entry points from one scoped package, declarations
covering multiple packages, and the same export name removed from an uncovered
sibling package. A repaired head retains its export and is labeled clean.

The incomplete inventory case labels a known default removal as `unresolved` and
keeps `unresolved-star` as a separate uncertainty diagnostic. Other known exports
hidden by the unresolved wildcard are not labeled as definite omissions.
Expected findings are authored in the fixture and matched one to one, including
package, entry point, export name, namespace, diagnostic kind and coverage state.
The test requires the exact case ID set and checks that shuffled entry points,
exports and declarations preserve results. A changed label is checked to produce
one extra and one miss.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/changeset-coverage-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The synthetic corpus measures 5 definite omissions and 1 unresolved-star
uncertainty: each group has precision 1 and recall 1. These are scores on the
listed normalized fictional inventories only. They do not measure extraction of
public exports or Changesets, a model or the complete ReleaseGuard agent, real
packages, compatibility, or release outcomes. No release threshold is set here.
