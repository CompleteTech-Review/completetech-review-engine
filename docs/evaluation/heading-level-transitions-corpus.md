# AccessFirst heading level transition corpus v1

This five-case synthetic corpus replays `evaluateAriaHeadingLevelContract` on
before and after observations for heading role transitions. It covers a preserved
native heading level, a converted heading with no explicit level, a valid level
above six, invalid explicit tokens, and an incomplete attribute inventory that
also contains a definite invalid value. Expected diagnostics are independently
labeled and matched one to one by code, role, value when present, source location,
WCAG references, and Tier 0 evidence fields.

Run the replay from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/heading-level-transitions-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The fixture replay reports four true positives, zero false positives and zero
false negatives (precision 1.00, recall 1.00). Two complete cases are clean. The
mixed case remains incomplete and has two incomplete observations; its absent
level does not produce a clean negative, while its present invalid token remains
a diagnostic. A deliberately changed role fails one-to-one scoring with one
spurious finding and one missed label.

These results apply only to the synthetic normalized observations and the role
mapping supplied in this fixture. They do not evaluate role resolution, source
extraction, browser behavior, or general accessibility conformance. They do not
set production thresholds or measure external corpora.
