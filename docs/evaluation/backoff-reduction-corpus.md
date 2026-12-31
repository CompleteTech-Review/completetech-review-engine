# Offline retry backoff reduction corpus v1

The seven synthetic comparisons in
`fixtures/evaluation/backoff-reduction-corpus-v1/corpus.json` exercise the
normalized retry backoff comparator. They cover an initial delay reduction, a
maximum delay reduction, both reductions together, a corrected policy, unchanged
effective waits, similarly named operations in separate scopes, and an ambiguous
duplicate identity. Every reduction label records its operation identity, type,
before and after values, unit, and source coordinates. The expected labels are
stored with the fixture cases and matched against actual comparator observations
one to one.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/backoff-reduction-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The focused run measured six true positives, zero extras, and zero misses across
the complete comparisons: precision 1 and recall 1. One ambiguous duplicate
identity was unavailable because the comparator correctly returned an
inconclusive result. That case is excluded from both rates, so it cannot be
counted as a clean zero finding or raise measured precision. The suite also
changes a diagnostic identity label and verifies the altered label produces one
extra and one miss.

These measurements cover only the listed synthetic normalized inputs. They do
not establish runtime retry behavior, production quality, or an evaluation floor.
The external evaluation repository, official floors, and regression gate remain
outside this fixture evaluation.
