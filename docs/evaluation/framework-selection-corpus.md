# Framework lint selection corpus v1

This offline synthetic evaluation runs `selectFrameworkLintRules` and
`projectFrameworkLintEvidence` together using the fictional cases in
[`framework-selection-corpus-v1/corpus.json`](../../fixtures/evaluation/framework-selection-corpus-v1/corpus.json).
Two cases use the exact same serialized ESLint report bytes: the fork selects the
platform inventory (`react/hooks`) and the same-repository example selects the
repository inventory (`vue/component`). The report also contains an unselected
lookalike (`react/hooks-extra`) and a fatal parser failure. Both selected findings
and parser failures are labeled independently, including their `changed_line`
classification. A corrected empty report has no labels. A mismatched execution
reference is unavailable and the projector is not called for it.

The Vitest suite requires the exact four case IDs and compares observations one to
one, so duplicate observations, extras and missed labels fail. It also changes a
label deliberately and confirms that the wrong label yields one extra and one
miss. Selected diagnostic scores are 2 true positives, 0 extras and 0 misses
(precision 1, recall 1). Parser-failure scores are 2 true positives, 0 extras and
0 misses (precision 1, recall 1). Unavailable configuration is recorded
separately: 1 mismatched execution reference, 0 projected results. The lookalike
rule is excluded by exact ID selection.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/framework-selection-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This confirms only deterministic behavior of the existing offline selection and
projection functions on this fictional corpus. It does not run ESLint or any
repository plugin, and it does not establish live execution provenance, a
companion evaluation dataset, a per-agent quality floor or a CI regression gate.
For issue #809, the offline corpus and measured precision/recall portions are
covered locally; adding seeded frontend cases to the companion repository,
agreeing a per-agent floor and enforcing that floor in CI remain open for the
evaluation and policy owners.
