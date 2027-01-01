# ShipReady environment health corpus v1

The synthetic corpus at
`fixtures/evaluation/shipready-health-corpus-v1/corpus.json` replays
`collectShipReadyEnvironmentHealth` with local readers and a fixed clock. Every
case covers two fictional environments receiving the same artifact digest. Literal
expected labels separately identify each environment's health and required release
evidence, alongside the combined missing and unknown summaries.

Cases include a healthy environment beside an observed unhealthy sibling, a later
healthy recovery, stale health with incomplete evidence, missing required evidence,
and a reader timeout represented by a rejected promise. The labels preserve the
difference between an observed `unhealthy` result and `unknown` health when a read
is stale or unavailable. Provenance, repository IDs, heads and artifact digests are
synthetic and have no connection to real deployments.

## Run locally

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/review exec vitest run test/shipready-health-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scoring and scope

The test requires the stable five case IDs and matches health and evidence labels
one to one by `(caseId, environment, area, evidence name)`, including each label's
status. The 30 expected labels replay as 30 true positives, 0 extras and 0 misses:
precision is 30/30 = 1 and recall is 30/30 = 1. Changing one health label produces
29 true positives, 1 extra and 1 miss, for precision and recall of 29/30.

This measures only deterministic local collector behavior against fictional
inputs. It does not measure live deployment identity, authorization, provenance
verification, release correctness, model quality or production thresholds. No
release threshold is set or changed by this evaluation.
