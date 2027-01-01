# ReleaseGuard protobuf field cardinality corpus v1

`fixtures/evaluation/protobuf-cardinality-corpus-v1/corpus.json` contains eight
fictional normalized descriptor comparisons with labels written independently of
`diffProtobufFieldCardinality`. They cover a field rename with unchanged
cardinality, repeated-to-singular and proto2 required-to-optional regressions,
field-number reuse across fully qualified message names, map-entry fields,
ambiguous descriptors, synthetic optional oneofs, and a corrected head with no
delta. Source references are included on findings where available.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/protobuf-cardinality-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test matches observations to labels one to one and scores only complete
inventories. The supported findings produce 5 true positives, 0 extras and 0
misses (precision 1, recall 1). Their paired source-reference observations produce 5 true positives,
0 extras and 0 misses (precision 1, recall 1). It asserts that all observations
stay at the `static_tool` evidence level. Two incomplete cases and one malformed
duplicate-field-number inventory are counted outside the precision and recall
denominator. Descriptor and field order permutation preserves the result. A
wrong label yields an extra and a miss, while a duplicate observation counts as
an extra and reduces precision.

This measures only the bounded helper on synthetic normalized inventories. It
does not measure descriptor extraction, authenticated revision binding, compiler
behavior, model performance, or real release outcomes. These results are not a
quality floor or CI policy. The external evaluation corpus and live evaluation
remain open; any per-agent floor or regression gate requires an owner decision.
