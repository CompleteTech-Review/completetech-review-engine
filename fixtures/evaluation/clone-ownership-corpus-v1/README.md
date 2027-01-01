# Clone ownership corpus v1

Versioned synthetic fixtures replayed through `detectCloneComponentSpread` to
measure changed duplication that crosses a component boundary. All expected
labels and evidence attributions are authored independently of the
implementation in `corpus.json`.

## Labels

Each case sets `determinate` to either `true` (scored for precision and recall)
or `false` (rejected input, reported separately as an unknown):

- `newly-connected-reversed-and-repeated` (`newly_connected`): two components
  (`billing`, `web`) share no cross-component clone pair on `base` and gain two
  distinct pairs across three files on `head`. Reversed pair endpoints, a
  leading `./` path, and repeated canonical pairs must collapse when counting.
- `expanded-existing-pair` (`expanded_pair`): an already connected component
  pair (`alpha`, `beta`) gains a new canonical pair and a third affected file on
  `head`. Reversed repeated endpoints of the base pair must not double-count.
- `same-component-duplication` (no diagnostic): changed duplication strictly
  within component `alpha`.
- `unchanged-cross-component-outside-diff` (no diagnostic): a cross-component
  clone pair whose ranges do not overlap the changed lines.
- `existing-pair-unchanged-count` (no diagnostic): edits inside an existing
  cross-component pair without adding canonical pairs or affected files.
- `missing-ownership-rejected` (rejected, `invalid_input`): a head clone block
  references a path absent from the component inventory.
- `mismatched-jscpd-version-rejected` (rejected, `invalid_provenance`): `base`
  and `head` snapshots come from different `jscpd` tool versions (`4.0.4` vs
  `4.0.5`).

Each entry in `expected` records:

- `code`: `cross-component-duplicate-spread`
- `status`: `newly_connected` or `expanded_pair`
- `components`: canonical sorted `[componentA, componentB]` pair
- `basePairCount`, `headPairCount`, `baseFileCount`, `headFileCount`
- `affectedFiles`: sorted affected head file paths
- `changedLines`: changed file line ranges from the answer key
- `example`: deterministic matched clone pair with `overlapsChangedLines` flags

Determinate cases also assert `expectedEvidence` (`source: "static_tool"`,
`evidenceLevel: "static_tool"`, `tool: { name: "jscpd", version: "4.0.5", tier: 0 }`).

## Local Vitest command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/clone-ownership-corpus.test.ts --maxWorkers=1
```

Or from `packages/evidence`:

```bash
pnpm exec vitest run test/clone-ownership-corpus.test.ts --maxWorkers=1
```

## Scope note

These synthetic offline fixtures do not execute `jscpd`, do not modify external
evaluation repositories, and do not set or change release thresholds.
