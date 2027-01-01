# Optional log ancestors corpus v1

`fixtures/evaluation/optional-log-ancestors-v1/corpus.json` is a synthetic replay
corpus for `compareLogConsumerParentPresence`. It covers two consumers requiring
the same nested field, a required sibling, an unrelated optional branch, an
ancestor that was already optional, and a consumer that tolerates absence. A
separate case repeats the leaf name in two branches and makes only one branch
optional. Clean, missing-path, and incomplete-inventory cases are labeled
independently.

A finding matches a label only when the complete diagnostic matches: code,
consumer ID, consumer schema version, event, full segmented affected path, and
full segmented `ancestorPath`. Matching is one to one, so duplicate findings
cannot reuse a label, and equal leaf names in different branches cannot share
credit. Missing paths and incomplete inventories must be inconclusive and are
excluded from complete-comparison precision and recall. The clean control is
scored for false positives. Current complete-case scores are 3 true positives,
0 extras, and 0 misses (precision 1, recall 1), with 0 clean-case false
positives.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/optional-log-ancestors-corpus.test.ts --maxWorkers=1
```

This measures only the existing static comparator on these synthetic cases. It
does not establish behavior for external schemas, runtime log absence, or an
owner-approved release floor. External replay and any release floor remain open
for their owners.
