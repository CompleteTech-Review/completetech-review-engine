# Protobuf enum reservation corpus v1

`fixtures/evaluation/protobuf-enum-reservation-corpus-v1/corpus.json` is a synthetic offline replay for `diffProtobufEnumReservations`. Fixed revision IDs cover a seeded regression, its corrected head, independent clean base and head revisions, and an incomplete head. The seeded replay reuses both inclusive endpoints of a reserved range, reuses a reserved name at a new number, includes two aliases at a reserved number, and pairs same short-name enums in different packages. A message with the same short name as an enum is recorded as a decoy and is not an enum descriptor.

The evidence test compares independently authored labels one to one by diagnostic code (reservation kind), fully qualified enum name, value name and number, before and after source attribution, and evidence level. Descriptor and value permutations must produce identical output. A deliberately perturbed enum-name label produces one false positive and one false negative. The corrected and independent clean replays have no labeled findings.

Run the replay from the repository root:

```sh
pnpm --filter @ctr/evidence exec vitest run test/protobuf-enum-reservation-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

On the six scorable seeded observations, the local result is **6 true positives, 0 false positives, 0 false negatives**, precision **1.00 (6/6)** and recall **1.00 (6/6)**. The incomplete replay reports `inventory-incomplete` and remains inconclusive; its visible candidate is unscored. Corrected and clean replays have zero observations, so they do not change the scoring denominators.

These results measure only the authored normalized-input corpus against the deterministic helper. They do not verify protobuf extraction, complete enumeration from real repositories, or production behavior. They set no quality floor or CI policy and do not update companion evaluation data.
