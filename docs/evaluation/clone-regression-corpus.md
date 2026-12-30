# CleanCode clone regression corpus v1

`packages/evidence/test/fixtures/evaluation/clone-regression-corpus-v1/corpus.json`
contains paired fictional clone inventories with independent expected pair labels.
The seeded pair changes only one endpoint; a second case has two pairs sharing a
block and checks changed-line attribution separately for both endpoints. Controls
cover a preexisting pair whose ranges move, reversed endpoint order, a corrected
follow-up, and changed lines with no observed pair. These controls ensure line
counts alone cannot produce a duplicate regression.

The ambiguous identity and partial inventory cases are marked unassessable and
checked separately from the clean and positive cases. They do not enter precision
or recall denominators. Assessable observations are matched one to one by case,
the exact stable block IDs and paths on both endpoints, and the changed-line
attribution booleans on both endpoints. The replay has 3 true positives, 0 false
positives, and 0 misses: precision is 3/(3+0) = 1 and recall is 3/(3+0) = 1.
Perturbing one expected endpoint identity yields 1 true positive, 1 false positive,
and 1 miss, with precision and recall both 1/2.

Run the focused replay from the repository root with Node 24 and dependencies
installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/clone-regression-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay proves only local helper behavior for these supplied complete and
unassessable inventories. It does not measure clone extraction, the CleanCode
agent, real repositories, a per-agent floor, or a CI gate. Those broader claims
remain unproven and require real evaluated data and owner decisions.
