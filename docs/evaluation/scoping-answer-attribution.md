# Scoping release answer attribution

`compareScopingReleaseAnswerAttribution` consumes the validated scoping corpus and
the same two replay outcomes used by `compareScopingReleaseCaseDeltas`. It returns
the existing aggregate `comparison` unchanged, plus case-local attributions for
requirement and contradiction labels that were lost or recovered between releases.

Requirement records contain the requirement ID and its supporting answer IDs.
Contradiction records contain the contradiction ID, its separate resolution answer
ID, and the conflicting answer IDs. IDs are scoped by `caseId`, so reused IDs in
different cases are never joined across cases. A changed label appears once in its
case and category even when multiple answer IDs support it; attribution does not
multiply the label count by the number of answers.

All fields for an incomplete case are `null`, matching the existing release delta
availability rules. Empty arrays mean both releases had complete outcomes and no
labels changed in that category. Returned data contains identifiers only; corpus
answer, question, rubric, and resolution prose is not copied into the report.

Run the focused offline suite from the repository root:

```bash
pnpm --filter @ctr/evaluation exec vitest run test/scoping-answer-attribution.test.ts --maxWorkers=1
```

This explains support in the authored fictional corpus from explicit replay labels.
It does not collect interviews, determine whether labels are true, alter tolerances,
or establish a release decision beyond the existing comparison result.
