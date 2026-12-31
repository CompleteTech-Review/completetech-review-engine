# Protobuf enum aliases and JSON consumers, v1

The six cases in `fixtures/evaluation/protobuf-alias-consumers-corpus-v1/corpus.json`
share a base inventory, retained fields and recorded JSON spellings. Each case
supplies a complete head inventory to both `diffProtobufEnumAliasOrder` and
`diffProtobufJsonEnumConsumerFit`. In both the `orders` and `shipping` packages,
`Event.current` (field 1) records `ACTIVE` and `Event.previous` (field 2) records
`LIVE` and `READY`. Both fields use their own package's `State` enum.

| Case                        | Preferred name for 1                              | Effect on recorded spellings                                                         |
| --------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Swap leading aliases        | `shipping.State` changes from `READY` to `ACTIVE` | All names retain their numbers                                                       |
| Remove recorded secondary   | Unchanged                                         | Only `orders.Event.current` loses `ACTIVE`, even though `READY` still means 1        |
| Reassign recorded spelling  | Unchanged                                         | Only `orders.Event.previous` changes the meaning of `LIVE` from 1 to 2               |
| Mixed packages              | `orders.State` changes from `READY` to `ACTIVE`   | In `shipping.Event`, field 1 loses `ACTIVE` and field 2 sees `LIVE` move from 1 to 2 |
| Swap secondary aliases      | Unchanged                                         | Both spellings retain their numbers                                                  |
| Remove unrecorded secondary | Unchanged                                         | No field records `OPEN`                                                              |

The leading swap changes only `declarationOrder`. A serializer that chooses the
first name can emit different text while the binary value stays compatible.
The consumer check follows each recorded spelling in the opposite direction,
from name to number.

## Local replay

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/protobuf-alias-consumers-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

| Comparison                     | True positives | Extras | Misses |  Precision |     Recall |
| ------------------------------ | -------------: | -----: | -----: | ---------: | ---------: |
| Preferred-name drift           |              2 |      0 |      0 | 1.00 (2/2) | 1.00 (2/2) |
| Field-specific incompatibility |              4 |      0 |      0 | 1.00 (4/4) | 1.00 (4/4) |

Both helpers must return `compared`. Within each case and comparison the test
matches each diagnostic once against independently written labels by full object
identity. This includes the code, qualified enum, names, numbers, evidence level
and, where applicable, the alias list and wire flag or the qualified message,
field number, field name and spelling. An unexpected result on a clean control
counts as an extra. Substituting a different package, field number or reassigned
number costs one miss and one extra each.

These local scores cover only the supplied synthetic normalized declarations.
They measure neither descriptor extraction nor runtime parsing or full
ReleaseGuard performance. The companion evaluation repository and regression
policy are unchanged. A per-agent floor remains an owner decision.
