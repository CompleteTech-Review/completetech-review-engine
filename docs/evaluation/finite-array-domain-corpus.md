# Finite array domain corpus v1

The versioned fixture at `fixtures/evaluation/finite-array-domain-corpus-v1/corpus.json` replays small before and after object schemas through `compareModelOutputEmptyArrayDomain`. Hand-authored labels identify each complete diagnostic by property, diagnostic category, minimum, distinct value capacity, and evidence level. Cases cover required and optional properties, an already impossible baseline, nullable enum members, enum shrinkage at and across capacity, removed uniqueness, and a mixed update where one property recovers while another remains impossible. The unsupported composition is recorded separately as unavailable.

The Vitest replay independently enumerates ordered arrays without replacement from each finite enum through the requested minimum. This checks whether any array of the required distinct length exists, including equality at the capacity boundary. Supported labels are matched one to one: 5 true positives, 0 false positives, and 0 false negatives; local precision is 5 / (5 + 0) = 1 and recall is 5 / (5 + 0) = 1. The unsupported case is inconclusive and excluded. A deliberately corrupted property label yields one miss and one extra, proving that matching does not rely on totals alone.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/finite-array-domain-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These local scores describe only this small synthetic replay. No model or general schema engine is invoked. The result does not estimate model quality, production behavior, or external evaluation performance, and it sets no quality floor. Broader evaluation remains open.
