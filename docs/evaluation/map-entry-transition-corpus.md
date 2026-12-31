# Protobuf map entry transition corpus v1

The fictional inventories in
`fixtures/evaluation/map-entry-transition-corpus-v1/corpus.json` replay
[`diffProtobufMapEntryConversion`](../architecture/protobuf-map-entry-conversion.md)
in both revision orders. At field 7, `orchard.north.Stock` changes from a map
with `CountsEntry` to repeated `CountPair`. At the same number,
`orchard.south.Stock` changes from repeated `Tally` to a map with `CountsEntry`.
The ordinary repeated `orchard.west.Stock.CountsEntry` has matching key and value
fields but no map declaration. It stays unchanged in both replays and in a
separate clean case that renames field 9.

Each observation consumes one exact label within its revision pair. Labels
include direction, fully qualified enclosing message, field number, both entry
names, source references, code and evidence level. The local run matched all
four labels with zero extras or misses, giving **precision 4/4 (1.00)** and
**recall 4/4 (1.00)**. The clean case emitted nothing. Changing just one
expected enclosing message or direction in the forward replay left one match,
one extra and one miss (precision and recall 0.50). Duplicating one observation
in place of the other produced the same counts.

Three unsupported cases are excluded from scoring. An ambiguous value and a
repeated key each produced no conversion. A missing imported entry made the
comparison inconclusive with a `message-inventory-incomplete` notice on the
after side. These results cover only supplied normalized descriptors. Schema
extraction, wire compatibility, external evaluation, a ReleaseGuard quality
floor and release gates remain outside this replay.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/map-entry-transition-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```
