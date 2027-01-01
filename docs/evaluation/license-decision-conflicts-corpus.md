# License decision conflict corpus v1

[`fixtures/evaluation/license-decision-conflicts-v1/corpus.json`](../../fixtures/evaluation/license-decision-conflicts-v1/corpus.json) is a hand-labeled synthetic replay set. The Vitest test builds the policy mapping, ScanCode inventory and coverage projection, then calls the existing internal `analyzeLicenseControlOutcomeConflicts` entry point. The case inventory includes two seeded defect PRs and one clean PR. It covers a contradiction with repeated matched observations and an unknown outcome, a same-rule clean repeat, unmapped and similarly named rules, same-named packages at different versions, similarly named packages, and a second version that stays conflict-free. Expected occurrence counts and unmapped provenance are asserted separately from the conflict decision, and the complete returned result is checked for every case.

The fixture follows the local corpus replay style used by the AccessFirst baseline at `fixtures/evaluation/access-first-baseline-v1/corpus.json`: stable case IDs, explicit clean and seeded-defect labels, exact expected outputs, and local one-to-one scoring. The measurements here apply only to the license conflict diagnostic.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/license-decision-conflicts-corpus.test.ts --maxWorkers=1
```

On the labeled conflict records, exact per-PR scoring is 2 true positives, 0 false positives and 0 misses: precision is 2/2 = 1.00 and recall is 2/2 = 1.00. The clean PR returns no conflicts and has no positive-label denominator, so its precision and recall are null. In scorer controls, adding a duplicate conflict gives 1 true positive and 1 false positive (precision 1/2 = 0.50, recall 1.00); dropping the true conflict gives 0 true positives and 1 miss (precision null, recall 0/1 = 0.00).

These are local results on three synthetic PRs, not an estimate of production quality. The test does not run OPA or ScanCode; it uses their normalized offline input shapes. External corpora, production evaluation, and owner-set evaluation floors remain open for the evaluation owners. No production behavior or floor is changed.
