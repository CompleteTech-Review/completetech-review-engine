# Cargo workspace impact corpus v1

`fixtures/evaluation/cargo-workspace-impact-corpus-v1/corpus.json` contains
synthetic, already decoded Cargo metadata for `compareCargoImpactPaths`. No Cargo
process is started. The complete case adds target reachability through two
workspace members, producing tied shortest routes for `tiedCaller`; the expected
witness selects `left` deterministically. It also covers direct and indirect
retained callers, a cycle, an external dependency, and a member that already
reached the target in base and therefore is not a new impact. Reversing resolve
node order and each dependency array preserves the result.

Labels are matched one occurrence at a time by module, reachability kind, and
the full witness chain. The corrected revision yields 6 true positives, 0
extras, and 0 misses: local precision is 6/6 = 1.00 and local recall is 6/6 =
1.00. The deliberately wrong `tiedCaller` witness yields 5 true positives, 1
extra, and 1 miss: local precision is 5/6 and local recall is 5/6. Precision and
recall are reported separately; these small fixture scores are not a quality
floor.

The retained package ID whose module label changes is unavailable for scoring.
The comparison must report incomplete identity and no impact conclusions; this
case is excluded from both metric denominators. These measurements cover only
the offline decoded-metadata comparison. They do not establish Cargo execution,
registry provenance, real repository behavior, model quality, or an evaluation
floor.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-workspace-impact-corpus.test.ts --maxWorkers=1
```
