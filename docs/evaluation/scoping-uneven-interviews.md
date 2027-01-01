# Uneven synthetic scoping interviews

`packages/evaluation/test/fixtures/uneven-interviews.json` is an additional local
`scoping-v1` fixture. Its three fictional projects have 3, 2 and 1 decided
requirements, and 1, 1 and 0 labeled contradictions. Answer, requirement and
contradiction identifiers are local to each project, so identifiers such as `a1`,
`r1` and `c1` are intentionally reused across projects. One requirement cites three
supporting answers. The clinic intake case also records two conflicting answers and
a later answer that resolves them. The trail map case has no contradictions; the
loader and scorer represent its contradiction rate as undefined.

The labels and replay values are synthetic examples created for this fixture. They
are not customer interview results, participant evidence, a provider run, or launch
evidence. Release names, rubric name and tolerance values in the test are local
inputs for exercising the comparison.

Run the focused check from the repository root:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/scoping-uneven-interviews.test.ts --maxWorkers=1
```

The replay test checks weighted totals against direct arithmetic: the baseline has
6/6 requirements, 2/2 contradictions and (2 + 4 + 3)/3 rounds; the candidate has
5/6 requirements, 1/2 contradictions and (3 + 5 + 4)/3 rounds. It includes an
explicit requirement miss, rejects a requirement outcome without its supporting
answer attribution, and makes a replay with a missing follow-up outcome incomplete
and incomparable. The comparison reports candidate-minus-baseline changes of -1/6,
-1/2 and +1 respectively. These checks demonstrate loader validation and metric
calculation on declared labels; they do not evaluate an interview system or establish
label truth.
