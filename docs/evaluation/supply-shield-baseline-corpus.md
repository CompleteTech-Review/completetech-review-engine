# SupplyShield CI attribution baseline corpus v1

The fictional dependency-change cases in
`fixtures/evaluation/supply-shield-baseline-v1/corpus.json` exercise the existing
`evaluateSupplyShieldCi` helper. Labels are authored from the synthetic scenarios,
separately from helper output. They cover reproduced built-image and signature
observations, unrelated findings on a shared head, non-reproduction, an incomplete
snapshot, and a clean control. Case IDs and labels are versioned; use a new corpus
version for incompatible changes.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/review exec vitest run test/supply-shield-baseline-corpus.test.ts --maxWorkers=1
```

The test runs the real helper for each finding, verifies availability messages, and
matches justified promotions one to one by case, finding ID, and resulting evidence
level. Unmatched promotions are extras (false positives); unmatched labels are
misses. The current corpus yields 3 true positives, 0 extras, 0 misses, precision 1,
and recall 1. Empty or missing required cases fail, and changing a label produces
an extra and a miss. A mismatched finding head is checked separately. Incomplete
availability remains unknown, while a complete empty snapshot reports no evidence.

This is a small local attribution baseline over synthetic observations. It does not
detect packages, verify provenance, evaluate live CI or a specialist model, or
complete the pending Tier 0 pack. It sets no quality floor or CI policy; broader
evaluation and any floor remain for their owners.
