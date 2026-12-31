# Multiple scoping resolutions, offline fixture

`fixtures/evaluation/scoping-multiple-resolutions/corpus.json` is a separate
fictional `scoping-v1` fixture. It covers an analytics platform, an offline field
research app, and a records archive. Each case has two distinct contradictions and
later answers that resolve both. Those shared resolution answers also support two
requirements in their own case. The fixture reuses answer IDs, requirement IDs, and
contradiction IDs across cases; expected answer support is case local. The records
are authored examples, not participant interviews or observed system behavior.
Rubric references point to the repository's existing fictional interview rubrics.

The focused Vitest suite loads this file with `loadScopingCorpus`, scores explicit
synthetic labels with `scoreScopingReplay`, and compares the labeled baseline and
candidate with `compareScopingReleases`. It verifies the case-specific support labels
and that swapping support sets between reused IDs is rejected. In the comparison
example, the candidate misses one of six contradictions, keeps all nine requirements
covered, and takes two additional rounds in one case. The result has contradiction
rate 5/6 against 1, requirement coverage 1 against 1, and mean rounds 14/3 against 4. The explicit synthetic tolerances are 0.1 for contradiction rate, 0 for coverage,
and 0.5 rounds; the first and third metrics therefore report regression. Omitting a
contradiction outcome instead makes that case incomplete and all aggregate comparison
metrics incomparable.

Run the focused offline check from the repository root:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/scoping-multiple-resolutions.test.ts --maxWorkers=1
```

The test demonstrates fixture validation and the arithmetic and classification of
caller-supplied labels. It does not run an interview, validate label truth, establish
real participant evidence, or show release acceptance. The tolerances are explicit
synthetic inputs, not approved policy. Owner decisions about recorded interview
consent and rubric regression gates remain open.
