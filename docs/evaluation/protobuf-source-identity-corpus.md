# Protobuf source identity corpus v1

`fixtures/evaluation/protobuf-source-identity-v1/corpus.json` is a synthetic, offline replay for `diffProtobufFieldNames` and `diffProtobufMessageRemovals`. The seeded case removes an empty message and renames a field on a retained message while preserving its JSON alias. It repeats the short message name and field number under another package and includes an unchanged sibling. The clean case reorders message and field declarations without changing their identities.

The corpus test runs both production comparators. Removal labels are keyed by the exact fully qualified message name. Source-field rename labels are keyed by the exact fully qualified parent message and field number, then scored with the before and after names. One-to-one exact matching prevents duplicate observations from earning extra credit. The removed message has no field identity and cannot earn rename credit. The cross-package pair demonstrates that equal short names and field numbers do not merge observations.

Incomplete inventories and duplicate field-number cases are explicit but uncertain. The test checks their inconclusive or ambiguous outcomes without including their observations in precision or recall. The duplicate case exercises the field-name comparator: message-removal validation shares the field inventory validator and rejects duplicate numbers as invalid normalized input. Precision and recall are computed on the definitive seeded replay; clean-case false positives are asserted separately.

Run the focused test with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/protobuf-source-identity-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This measures only authored normalized inputs against the existing deterministic helpers. It does not verify extraction from `.proto` source, completeness of real inventories, actual protobuf compiler behavior, wire compatibility, GitHub integration, or any release-quality floor. No production implementation, companion repository, or owner-approved floor is changed.
