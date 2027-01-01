# JourneyWise action and destination corpus v1

`fixtures/evaluation/journey-action-destination-corpus-v1/corpus.json` contains
fictional normalized checkout, settings, and account flows. The fixed revision
IDs represent a seeded revision, a corrected revision, and an independently
clean revision. Checkout and settings share state and action labels, while the
account sibling is unchanged. Labels were written from the scenario definitions
without using `compareJourneyTransitionLoss` output.

The seeded to corrected pair labels a removed direct checkout action even though
the payment destination remains reachable through the details route. It also
labels a unique settings action retarget and a removed settings destination
alternative. A reversed edge-order replay checks permutation stability. The
corrected to clean pair is a clean control. An incomplete graph must return an
inconclusive result and is reported as unscored.

From the repository root with Node 24 and dependencies installed, replay it with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/journey-action-destination-corpus.test.ts --maxWorkers=1
```

The test matches each diagnostic one to one by code and flow/action/destination
identity. Unmatched diagnostics count as false positives; unmatched labels count
as misses. The current six scored observations produce 6 true positives, 0 false
positives, and 0 misses: local precision 1 and recall 1. A perturbed label yields
2 true positives, 1 false positive, and 1 miss (precision and recall 2/3). The
corpus has one unscored incomplete case.

This is a small offline evaluation on fictional graphs. It measures normalized
transition comparison only and makes no claim about actual user behavior. It
does not set a quality floor or CI gate; those remain owner decisions.
