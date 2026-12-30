# Migration CHECK enforcement corpus v1

`fixtures/evaluation/check-enforcement-corpus-v1/corpus.json` is a fictional,
offline corpus for `compareMigrationCheckEnforcement`. It has seven independently
labeled cases: a retained CHECK stops enforcing new writes; schema and table name
collisions; changed expression identity; missing enforcement information; an
incomplete inventory; a validation-only change; and validation changing alongside
a real enforcement loss. Each positive label names the exact schema, table,
constraint, expression identity, direction of change and migration source path and
line.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/check-enforcement-corpus.test.ts --maxWorkers=1
```

The suite checks the exact case inventory and matches observations to labels one
to one, including source references. An intentionally altered constraint label is
rejected. Among five conclusive cases, the focused command measured **precision
1.00** and **recall 1.00** (three true positives, zero false positives and zero
false negatives). The two unavailable cases are the missing-enforcement and
incomplete-inventory cases; neither emits an enforcement-loss observation. The
validation-only case produces no observation, while the paired case still detects
the independently labeled enforcement loss.

These results describe only the authored synthetic corpus and deterministic helper.
They do not establish SQL parsing behavior, live migration coverage or an agent
quality floor. No external repository was changed, and setting an official floor
remains an owner decision.
