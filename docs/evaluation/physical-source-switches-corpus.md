# Physical source switches corpus v1

`fixtures/evaluation/physical-source-switches-corpus-v1/corpus.json` contains three
hand-labeled synthetic cases replayed through the unchanged
`compareDbtSourceRelationDrift` helper. The seeded case exchanges database and schema
destinations for two retained `orders` source IDs in separate packages; the same
logical table name is kept distinct by package. A third package's `orders` source is
unchanged. The case also includes an unmatched logical rename and a retained source
whose database substitution is unresolved while its schema and identifier are
resolved. The clean case has stable relations. The partial catalog case labels its
change as unknown evidence and keeps it out of confirmed findings.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/physical-source-switches-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

Expected finding labels are matched one to one within each case by source ID,
package, and component. Unknown diagnostics are checked separately. On the two
complete cases, the local finding score is 6 true positives, 0 extras, and 0 misses:
precision is 6/(6+0) = 1 and recall is 6/(6+0) = 1. The one partial catalog case is
excluded from those denominators. The test perturbs one expected component and
checks for one extra and one miss. Synthetic connection and SQL strings in ignored
input fields are asserted absent from serialized output.

These counts describe only this versioned synthetic replay. They do not set quality
floors or CI gates, and do not establish dbt parsing, warehouse state, downstream
dependency changes, or data movement. Findings retain `model_inferred` attribution;
partial catalog evidence remains unknown.
