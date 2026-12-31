# Gherkin background requirement corpus v1

The versioned synthetic corpus at `fixtures/evaluation/background-requirement-corpus-v1/corpus.json`
replays `traceGherkinBackgroundEdits` against independently hand-labeled scenario
locations and requirement-target outcomes. Scenario identity includes path and line,
so equal titles are evaluated as distinct locations. Target labels include the
scenario location, target kind and identifier, plus the resolution status.

The cases cover a feature background range touching only its endpoint, a neighboring
unchanged background, an inner-rule-only edit, and simultaneous feature and rule
edits. The simultaneous case verifies that a scenario selected at both levels occurs
once. Separate cases record unknown rule membership, ambiguous authorized target
resolution, and an absent target with incomplete inventory. A clean negative range
has no expected scenario or target labels. These incomplete and ambiguous outcomes
are checked separately from clean negatives and from exact resolved-target scoring.

The test scores scenario locations and target outcomes one to one. At this corpus
version, all 9 labeled scenario observations and all 9 labeled target observations
match exactly: precision 1.0 and recall 1.0 for each set. The deliberately incorrect
scenario-line control produces one false positive and one false negative, with
precision and recall 0.5. The single unknown-membership candidate, ambiguous target,
and unknown missing target each replay in their own category.

Replay the corpus with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/background-requirement-corpus.test.ts --maxWorkers=1
```

These are local synthetic results for the current tracer. They do not measure an
external corpus or establish a threshold or release gate. The corpus does not parse
Gherkin; callers still supply normalized locations, membership, and authorized
targets as described in [the trace contract](gherkin-background-trace.md).
