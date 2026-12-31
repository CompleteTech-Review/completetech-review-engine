# Protobuf oneof rename corpus v1

The fictional normalized descriptor pairs in
`fixtures/evaluation/oneof-rename-corpus-v1/corpus.json` replay
`diffProtobufOneofNames` directly. They cover a straightforward rename and two
group names swapped across unchanged member sets. Stable group identity is the
qualified message name plus the sorted field numbers; the ordinary rename also
checks source references from both revisions. Reversing message and field order
preserves the observations.

The replay labels three supported rename observations. Local precision is 3/3
(1.0) and recall is 3/3 (1.0). A scorer mutation that exchanges the two expected
member sets while preserving the plausible before/after names yields 0 true
positives, 2 extras and 2 misses (precision 0, recall 0).

Four unsupported negative controls are reported separately: split, merge,
retained member type change, and synthetic proto3 optional wrappers. The one
incomplete-membership case is also separate: the comparator is inconclusive,
reports unresolved membership, and emits no rename. These cases are not folded
into the precision or recall denominator.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/oneof-rename-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

These measurements apply only to the listed caller-normalized fictional
inventories and source-name observations. They do not evaluate descriptor
extraction, other revisions, wire compatibility, external evaluations, or a
production quality floor. The caller remains responsible for binding both
inventories to the intended revisions. No compiler is invoked.
