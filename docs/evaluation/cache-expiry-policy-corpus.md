# Cache expiry policy corpus v1

This offline fixture evaluates `reviewCacheExpiry` across a staged change from finite expiry to explicitly disabled expiry. Its five authored cases cover a shortened finite requirement with an unchanged 900 second setting, equality at the allowed 600 second threshold, an explicitly disabled setting, a missing setting, conflicting requirements, and the same `reviewCacheExpiry` resource in prod and staging. Labels are written from the synthetic inputs independently of the helper output and score each known violation by environment, resource, and reason.

The replay matches observations one to one within each case. It checks setting source attribution and requirement (policy) source attribution independently. Equality observations are clean controls. Missing-setting and conflicting-requirements observations are unavailable evidence, counted separately and excluded from violation precision and recall; no runtime default is inferred from an absent or conflicting input.

Run locally from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/cache-expiry-policy-corpus.test.ts --maxWorkers=1
```

On this fixture, the replay measures **3 true positives, 0 false positives, and 0 misses** for known violations. Precision is **3/(3+0) = 1.00** and recall is **3/(3+0) = 1.00**. There is **1 clean equality control**, **1 missing-setting case**, and **1 conflicting-requirements case**; the two unavailable cases are reported outside the precision and recall denominators. A deliberately changed environment label produces one miss and one extra result, demonstrating that the scorer detects both. Source coordinates are validated separately by role for each diagnostic.

This is a small deterministic synthetic replay of the local comparison helper. It does not establish model quality, a quality floor, production behavior, or CI gates, and it does not evaluate the companion repository. The results provide no evidence about any vendor-specific interpretation of a missing or disabled expiry setting. Broader evidence, any model quality floor, and changes to production or CI remain open for the relevant owners.
