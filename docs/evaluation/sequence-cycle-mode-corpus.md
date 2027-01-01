# DataGuard sequence cycle mode corpus v1

[Seven synthetic inventory pairs](../../fixtures/evaluation/sequence-cycle-mode-corpus-v1/corpus.json)
exercise [`analyzeMigrationSequenceCycleDrift`](../architecture/migration-sequence-cycle-drift.md)
offline. Each case has a unique ID and independently authored literal labels.

| Case                                 | Expected result                                                                                                                                                                                               |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `opposite-changes-across-schemas`    | Cycling starts on `sales.order_seq` and stops on `billing.order_seq`. The case-sensitive peer `Sales.order_seq` stays unchanged.                                                                              |
| `descending-cross-schema-rename`     | Cycling stops as `legacy.credit_seq` moves to `ledger.refund_seq`. The negative increments and adjacent 64-bit lower bounds remain exact decimal strings.                                                     |
| `pure-rename`                        | Renaming `support.case_seq` to `support.ticket_seq` preserves cycling.                                                                                                                                        |
| `bounds-and-unmapped-replacement`    | A new upper bound and an unpaired removal and addition with the same short name yield no change in cycle mode on a retained sequence.                                                                         |
| `unknown-alongside-confirmed-change` | Two explicit mappings distinguish identically named sequences. Cycling starts on `east.parcel_seq` moved to `dispatch.label_seq`. The new mode for `west.parcel_seq` moved to `returns.label_seq` is unknown. |
| `unknown-before`                     | Missing prior cycle metadata leaves the comparison inconclusive.                                                                                                                                              |
| `incomplete-inventory`               | The analyzer rejects the incomplete head inventory before reporting any change.                                                                                                                               |

The [Vitest suite](../../packages/evidence/test/sequence-cycle-mode-corpus.test.ts)
matches each output once within its case. It compares the exact original
`(schema, sequence)` and destination (`renamedTo` when mapped, otherwise the
original identity), change code, both cycle modes, increment directions, bounds
and all migration `(path, line)` references in sorted order. Sources describe
the whole migration pair. The suite also checks static provenance, input
preservation and stability under reordering.

## Measured results

The five scored cases include two clean pairs and the confirmed change from the
mixed pair. **Precision was 4/4 = 1.00 and recall was 4/4 = 1.00** with four
true positives, zero extras and zero misses. The two `missing-cycle-metadata`
entries matched separately (2/2, zero extras and zero misses). Neither they nor
the one rejected inventory count as clean comparisons or enter the change
metrics.

Changing just the original schema, destination name, change code or a migration
line in the descending case produces one miss and one extra (precision 0,
recall 0). Duplicating the output produces one match and one extra.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/sequence-cycle-mode-corpus.test.ts --maxWorkers=1
```

These results measure only the helper on normalized inputs. No SQL was parsed
or executed and no live agent was evaluated. Production code, external datasets,
CI gates and quality floors remain unchanged.
