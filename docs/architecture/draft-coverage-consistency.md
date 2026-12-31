# Draft coverage and hierarchy consistency

`packages/planner/test/draft-coverage-consistency.test.ts` feeds one draft, selection, and task list to both `previewDraftCoverage` and `buildRecommendationHierarchyBinding`. Its expected coverage values are enumerated in the test: decided requirements form the denominator, assumptions and proposed recommendations do not, operational needs trace tasks, and an accepted recommendation without a task remains uncovered. A requirement shared by two tasks is covered by both; the generated hierarchy binding follows the explicit task key mapping, including a deliberately crossed mapping fixture.

The test changes the selection and checks that the displayed preview line, hierarchy coverage summary, denominator, eligibility, and uncovered decisions agree. It then obtains a green result, revises the draft, verifies both helpers reject the earlier selection as stale, and confirms a freshly digested selection produces the current coverage result.

Run locally from the repository root with:

```bash
pnpm --filter @ctr/planner exec vitest run test/draft-coverage-consistency.test.ts --maxWorkers=1
```

This establishes offline consistency for the supplied fixture and the two pure helpers. It does not establish approval policy, owner decisions, persisted selection behavior, or live rendering.
