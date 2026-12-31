# Protobuf extension number corpus v1

The synthetic fixture at `fixtures/evaluation/extension-number-corpus-v1/corpus.json` replays normalized before and after inventories through `diffProtobufExtensionCollisions`. Its labels identify each new colliding pair by both fully qualified extension names, extendee, number and source attribution. A third extension joining an existing collision labels only its two newly formed pairs; the baseline pair is pre-existing and excluded from scoring. Other cases cover equal numbers on distinct extendees, a resolved collision, reordered inventories, incomplete imports and an unknown missing inventory.

The Vitest replay matches labels one to one, so a correct total with a wrong pair fails. The two available cases yield 2 true positives, 0 false positives and 0 misses: precision is 2 / (2 + 0) = 1 and recall is 2 / (2 + 0) = 1. Incomplete-import and missing-inventory cases are reported as unavailable evidence and excluded from these totals. A test mutates one label's source attribution and confirms it no longer matches.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/extension-number-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

This small fixture measures only pair replay over supplied normalized inventories. It does not invoke `protoc`, extract inventories, infer binary compatibility when inventory is unavailable, or set a quality floor. Real package coverage and any quality target remain open.
