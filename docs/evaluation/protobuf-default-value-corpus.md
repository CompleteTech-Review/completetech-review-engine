# Protobuf default value corpus v1

Run the offline replay from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/protobuf-default-value-corpus.test.ts --maxWorkers=1
```

The versioned fixture contains seven fictional pairs of caller-normalized proto2
inventories. It covers changed boolean, integer, and string defaults, removal of
an explicit nonzero default, addition of an explicit value equal to the implicit
integer default, a restored revision, and an incomplete inventory. The integer
case repeats field number 1 in two unrelated messages and checks the fully
qualified message and field identity. Expected diagnostics are recorded in the
fixture independently from the replay. Matching consumes each expected identity
once, so a missing label and an extra label cannot cancel each other out; the
test mutates an expected field number to verify that scoring behavior.

The local fixture result is five true positives, zero extras, and zero misses
across six compared cases (precision 1.0, recall 1.0). One case is inconclusive
and has two expected diagnostics: the observed default change and the
incomplete-inventory notice. Its results are checked exactly but excluded from
the complete-comparison precision and recall. These are counts for this small
fictional corpus, not an external evaluation, a quality threshold, or a release
gate. The replay uses normalized JSON inputs only; it does not run `protoc`,
extract or publish schemas, or establish production inventory provenance.
