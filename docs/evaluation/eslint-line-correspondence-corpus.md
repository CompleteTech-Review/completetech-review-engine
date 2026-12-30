# ESLint line correspondence corpus v1

This offline replay evaluates `compareEslintCleanCodeDelta` using synthetic ESLint JSON reports. It does not invoke ESLint or discover files. Reports use different absolute checkout roots and the replay supplies each trusted root, so labels are scored on normalized repository relative paths.

The corpus has three scoreable fixed revision pairs: `eslint-corpus-seeded-before-v1` to `eslint-corpus-seeded-after-v1`, `eslint-corpus-corrected-before-v1` to `eslint-corpus-corrected-after-v1`, and `eslint-corpus-clean-before-v1` to `eslint-corpus-clean-after-v1`. The seeded pair moves a preexisting `no-console` diagnostic from line 10 to line 14 with explicit correspondence and adds the same rule at line 30. A matching message also appears in a different file, proving that path and rule identity are respected. The corrected pair retains a mapped `no-alert` violation while adding a `no-debugger` violation. The independent clean pair has no diagnostics. Expected labels are authored in the fixture and match one to one on classification, normalized path, rule, start and end coordinates, and normalized change classification.

The fourth fixed pair, `eslint-corpus-mismatch-before-v1` to `eslint-corpus-mismatch-after-v1`, has incompatible configuration references. Its comparison is unavailable and contributes no measured labels.

Replay command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/eslint-line-correspondence-corpus.test.ts
```

Observed local score: 4 true positives, 0 false positives and 0 false negatives; precision 1.00 and recall 1.00. A deliberately shifted expected coordinate yields 3 true positives, 1 false positive and 1 false negative (precision 0.75, recall 0.75), demonstrating that coordinate errors fail the one-to-one match. One case is unscored because configuration comparison is unavailable.

This is synthetic offline evidence for the comparator only. It does not run ESLint, establish a representative production accuracy estimate, add evaluation floors, or change CI policy.
