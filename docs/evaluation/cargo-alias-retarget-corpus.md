# Cargo alias retarget corpus v1

`fixtures/evaluation/cargo-alias-retarget-corpus-v1/corpus.json` contains
synthetic, already decoded Cargo metadata for `compareCargoRenamedEdgeTargets`.
No Cargo process is started and no external service is contacted.

The workspace models two owning members (`member:alpha` and `member:beta`) that
share the `codec` alias across both `normal` and `dev` dependencies pointing to
`member:svc-a` and `member:svc-b`. Five cases cover the offline comparison:

1. `swap-shared-alias-targets-preserving-counts` (defect): swaps the `normal`
   `codec` targets between `member:svc-a` and `member:svc-b` while keeping both
   `dev` dependencies and all alias counts unchanged (4 `codec` edges in base and
   4 in head).
2. `version-only-bump-shared-alias` (clean): bumps every workspace package ID
   and version while keeping stable member identities and targets unchanged.
3. `target-filter-change-shared-alias` (clean): changes `member:alpha`'s
   `normal` `codec` dependency filter from unconditional (`null`) to `cfg(unix)`
   without changing the resolved target member.
4. `ambiguous-shared-alias-resolution` (ambiguous): resolves `member:alpha`'s
   `normal` `codec` alias to both `member:svc-a` and `member:svc-b` in head; it
   reports 1 ambiguous edge and 0 retargets and is excluded from the retarget
   metric denominators.
5. `repaired-shared-alias-swap` (repaired): restores both `normal` `codec`
   dependencies to their original targets, clearing both retargets.

Independent labels are matched one occurrence at a time by owning member
(`fromMemberId`), alias, dependency kind, prior target member, and new target
member. Across the four non-ambiguous cases, the comparison records 2 true
positives, 0 false positives, and 0 misses: local precision is `2/2 = 1.00` and
local recall is `2/2 = 1.00`.

For `swap-shared-alias-targets-preserving-counts`, a deliberately wrong
prediction that swaps the two retargets between `member:alpha` and `member:beta`
scores `2/2 = 1.00` precision and `2/2 = 1.00` recall under name-only (`alias`)
matching (false matches), but `0/2 = 0.00` precision and `0/2 = 0.00` recall
under exact matching. Reversing `resolve.nodes` and each `deps` array preserves
the exact output.

These local scores measure only the offline synthetic fixture. They do not set a
release floor and do not establish Cargo execution, registry provenance, real
repository behavior, or model quality.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/cargo-alias-retarget-corpus.test.ts --maxWorkers=1
```
