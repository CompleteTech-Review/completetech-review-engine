# Go cycle corpus v1

Replay `corpus.json` with `packages/evidence/test/go-cycle-corpus.test.ts`. The
fixture contains fictional, already-decoded package inventories; replay does not
run `go list`, resolve modules, or establish live tool provenance. Expected
component labels are stored separately from the comparator output. Only newly
introduced components count as defects: unchanged cycles are retained as context,
and incomplete comparisons are reported as unscored. The external dependency in
the seeded case is excluded from the internal graph.

These local results characterize this bounded corpus only. They do not establish
an approved precision or recall floor, and they do not change the external
evaluation gate. The evaluation owner must set any floor after the required
baseline and replay decisions.
