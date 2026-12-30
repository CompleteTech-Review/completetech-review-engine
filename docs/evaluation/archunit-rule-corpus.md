# ArchGuard ArchUnit rule correlation corpus v1

`packages/evidence/test/fixtures/evaluation/archunit-rule-corpus-v1/corpus.json`
contains five synthetic JUnit inputs with independent labels for exact
finding-to-rule identity. The replay sends each XML string through
`normalizeJunit`, then sends the normalized report and separate associations
through `projectArchGuardCiFindings`. Matching uses finding ID, exact rule class,
and exact rule name, so the same short method name in different classes cannot
cross-match.

The corpus covers a failed and a passing rule with the same short name in
different classes, missing and conflicting associations, a skipped case, a
failed rule whose architecture type ceiling forbids promotion, and an incomplete
collection. Complete cases are scored as known observations; incomplete
collection is kept in an unknown cohort and cannot produce a positive. A
scope-mismatched report is rejected and likewise cannot produce a positive.

From the repository root, run the focused replay:

```sh
pnpm --filter @ctr/evidence exec vitest run test/archunit-rule-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay measured 2 true positives, 0 extras and 0 misses. Precision is 2/2
(1.00) and recall is 2/2 (1.00). Changing one independent class label produces
1 extra and 1 miss, with precision 1/2 and recall 1/2. The ceiling case still
correlates to its failed exact rule but remains `model_inferred` and is not
promoted because its declared ceiling is `static_tool`.

This replay measures local normalization and projection helpers using synthetic
bytes. It requires no Java build or external CI and does not measure an agent,
real runner provenance, customer CI upload, end-to-end scope authorization, or
production rule-association quality. Agent floors and CI gates are unchanged;
any such evaluation floor remains an owner decision.
