# Requirement source ambiguity evaluation corpus

This synthetic corpus replays `correlateRequirementScenarioCoverage` on the before
and after snapshots in each case. It covers equal identifiers in the issue and
project requirement namespaces, repeated references and repeated scenario
locations, an issue with conflicting authorized sources, a conflict that resolves
when one source disappears, a uniquely bound requirement that loses its last
scenario reference, and a partial scan.

The test compares each revision's complete ordered output with its independent
expected labels. This checks status separation (`referenced`, `unreferenced`,
`unknown`, and `ambiguous`), exact scenario paths, lines and names, candidate
sources, and `model_inferred` evidence. New unreferenced labels are scored only
for targets that were `referenced` before and are `unreferenced` after when both
inventories are complete. An incomplete inventory cannot support that comparison;
`unknown` and `ambiguous` are checked as distinct expected outcomes and never
count as clean or as new unreferenced results.

Labels are matched one to one using kind, identifier, and authorized source.
Fixture precision is true positives divided by true positives plus false
positives; fixture recall is true positives divided by true positives plus false
negatives. The corpus has 1 true positive, 0 false positives, and 0 false
negatives, for precision 1.0 and recall 1.0. A separate test supplies one missed
and one spurious label and asserts both produce nonzero errors, so an evaluation
regression cannot pass by merely reporting a score.

## Local execution

From the repository root, run:

```bash
pnpm --filter @ctr/evidence exec vitest run test/requirement-source-ambiguity-corpus.test.ts --maxWorkers=1
```

This is an offline replay of caller-normalized synthetic JSON. It makes no
project API calls, does not authenticate real targets, and does not change
production thresholds, external corpora, or analyzer code. The result is
`model_inferred`; it is not evidence that a live project inventory is complete or
that a requirement is implemented.
