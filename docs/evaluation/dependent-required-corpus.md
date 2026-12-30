# ModelGuard dependentRequired retained-path corpus v1

The synthetic corpus in `packages/evidence/test/fixtures/evaluation/dependent-required-corpus-v1/corpus.json` exercises `compareModelRequiredDependencies` on retained nested inline object paths. Fixed case IDs cover a seeded sibling transition, its corrected revision, an independently authored clean revision, unchanged declarations with reordered properties and dependency arrays, and an unsupported composition schema. The seeded pair adds the `account` → `reference` obligation under `billing` while removing the `account` → `taxId` obligation under `shipping`; both siblings use the same property names. Expected labels are authored in the fixture and include path segments, trigger, companion, and change kind.

Run the replay from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dependent-required-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay pairs observations and labels one to one by all four edge identity fields. Across the supported cases it records 4 true positives, 0 false positives, and 0 misses: precision is 4 / (4 + 0) = 1 and recall is 4 / (4 + 0) = 1. Perturbing one independently authored path label yields 1 true positive, 1 false positive, and 1 miss (precision 0.5, recall 0.5), proving label drift affects the score. The unsupported composition case returns one `inconclusive` diagnostic, remains at `model_inferred`, and is reported as one unscored case.

Every result and diagnostic is checked against the `model_inferred` evidence ceiling. This local replay evaluates only the bounded offline comparator on synthetic schema pairs. It does not establish a quality floor, change CI policy, evaluate model execution, or cover conditional schemas; production code, companion data, and prompts are outside this corpus.
