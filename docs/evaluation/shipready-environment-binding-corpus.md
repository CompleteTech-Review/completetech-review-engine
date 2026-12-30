# ShipReady environment binding corpus

`shipready-environment-binding-corpus.test.ts` replays the fixed synthetic
observations in
[`corpus.json`](../../fixtures/evaluation/shipready-environment-binding-corpus-v1/corpus.json)
through `collectShipReadyEnvironmentHealth` with local readers. The two
environments share a commit within each revision and use distinct installation
and repository deployment identities. No deployment or production code is
changed.

The seeded revision includes a swapped environment response, a stale response,
and a rejected reader, each next to a healthy sibling. The corrected revision
contains a current unhealthy production observation bound to its own identity.
The independent clean revision has current healthy observations in both
environments. The replay changes reader completion order and verifies stable
results, rejects duplicate targets before readers run, and checks each
environment's evidence plus aggregate `missingEvidence` and `unknown` entries
against the documented collector contract.

Only independently labeled, conclusive environment outcomes are scored. Labels
are joined one to one by case ID and environment name; unknown outcomes from the
swapped, stale, and rejected reads are unscored. The failed reader is counted
separately from confirmed unhealthy health. For the seven scored environment
outcomes, unhealthy-signal scoring yields 1 true positive, 0 false positives,
and 0 false negatives: precision is 1.00 and recall is 1.00. The other three
environment outcomes are unscored. Perturbing the corrected production label
produces a false positive and changes the measured score, which the test asserts.

Run the local replay with:

```sh
pnpm --filter @ctr/review exec vitest run test/shipready-environment-binding-corpus.test.ts --maxWorkers=1
```

This is a small deterministic synthetic contract regression. It does not
establish real deployment identity, live health, release policy, or a production
quality floor. It does not change CI policy or evaluation quality floors.
