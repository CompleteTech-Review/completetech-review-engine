# FrontendForge framework rule option drift corpus v1

The [six synthetic PRs](../../fixtures/evaluation/framework-option-corpus-v1/corpus.json)
exercise the existing [option comparator](../architecture/framework-rule-option-drift.md)
for #809 (`CTR-E15-F07-T06`). Each PR supplies resolved per-file entries and
execution references for two platform configurations. Both snapshots use the
same plugin pins. The test passes only inputs to `compareFrameworkRuleOptionDrift`
and checks the result against hand-written labels.

| PR                       | Expected outcome | What the comparison tests                                                                                               |
| ------------------------ | ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `ordered-array-override` | 1 change         | Only `src/Checkout.vue` swaps `props` and `emits`. The same Vue rule in `src/Profile.vue` only reorders object keys.    |
| `equivalent-object-keys` | Clean            | Outer and nested key order changes preserve values. Severity `2` means `error`.                                         |
| `missing-vs-null`        | 2 changes        | Explicit null replaces both an absent options field and an absent nested property on different rules in `src/Cart.tsx`. |
| `severity-only`          | Clean            | The comparator skips the rule moving from warn to error and verifies one unchanged retained rule.                       |
| `fork-platform-only`     | 1 change         | Both rules change options. The fork selects the platform rule and skips `custom/repo-only`.                             |
| `mismatched-execution`   | Unavailable      | The after execution reports `platform-v1` for `platform-v2`, producing `execution_mismatch` on the after side.          |

The test reverses the two files before, after and on both sides. All three
replays must preserve the complete result, including the Checkout attribution.
These replays do not add PRs to the score.

## Local results

Five comparisons completed, covering three defect PRs and two clean PRs.
The one unavailable PR contributes neither clean coverage nor change labels.
An incomplete result fails the test. A clean PR must have at least one
unchanged retained rule and zero option changes.

Each reported change matches at most one label in its own PR by
`(file, plugin, ruleId)`. Across the five comparisons there were **4 true
positives, 0 false positives and 0 misses**. Precision was **1.00** (4/4
reported) and recall was **1.00** (4/4 labeled). Changing any one identity
field costs one extra and one miss. Duplicating a report costs one extra.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/framework-option-corpus.test.ts --maxWorkers=1
```

This offline replay measures option drift on synthetic data. It does not run
ESLint, load repository plugins, verify live provenance or measure agent quality.
For #809 the evaluation maintainers still need to add companion cases to
`completetech-review-evals` and replay the agent. The owner must decide the
quality floor in #413 before CI maintainers can enforce it on manifest or
prompt changes.
