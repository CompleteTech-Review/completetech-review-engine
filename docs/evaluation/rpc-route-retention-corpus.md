# ReleaseGuard RPC route retention corpus v1

The eight synthetic inventory pairs in
`fixtures/evaluation/rpc-route-retention-corpus-v1/corpus.json` carry literal
labels authored independently of
[`diffProtobufRpcHttpBindingLoss`](../architecture/protobuf-rpc-http-binding-loss.md).
Run the local replay from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/rpc-route-retention-corpus.test.ts --maxWorkers=1
```

## How the labels were derived

Pair methods by fully qualified service and method name. Keep pairs with identical
request and response types and matching client and server streaming flags, treating
omitted flags as false. Within each retained method, combine primary and additional
bindings into one set of verb and path pairs. For each old pair, compare selectors
if the route survives. Label an absent pair as removed only when the new inventory
and service are complete.

Both regional services start with PATCH and PUT on `/v1/books/{id}` and the same
`Update` signature. The service order reverses in the new inventory.

| Method                 | Route | Before | After          | Label                   |
| ---------------------- | ----- | ------ | -------------- | ----------------------- |
| `east.v1.Books.Update` | PATCH | `book` | `book`         | None                    |
| `east.v1.Books.Update` | PUT   | `book` | Absent         | `removed-binding`       |
| `west.v1.Books.Update` | PATCH | `book` | `book.details` | `changed-body-selector` |
| `west.v1.Books.Update` | PUT   | `book` | `book`         | None                    |

In `swap-with-two-losses`, the retained POST becomes primary, PATCH moves to
an additional binding and changes from `book` to `*`, and the legacy POST
disappears. The paired `partial-with-visible-change` case changes only the
after inventory's completeness. Both PATCH selectors remain visible, so the
selector change stands. The missing legacy POST cannot establish a removal.
The other two inconclusive cases isolate an incomplete service and unknown
annotations.

Three controls have explicit empty labels. A swap with reordered bindings and
an added route preserve every old pair. A changed request type and a changed
streaming flag put two methods outside this binding comparison.

## Local results

Vitest checks the version, status and complete ordered `static_tool` diagnostics
for every case. A selector change cites both bindings. A removal cites the old
binding and the new method. The legacy POST has no old source, so its removal
cites only the new method.

The scorer matches full diagnostics one to one within each of the five complete
cases, including any extras on controls. It excludes all three inconclusive cases,
including the witnessed selector change. Two removals and two selector changes
matched, with zero extras and zero misses. **Precision was 4/4 (1.0) and recall
was 4/4 (1.0).** Assigning the east PUT removal to west in a copy of the regional
labels left one match, one extra and one miss on that case.

These results cover only the supplied normalized inventories. Descriptor
extraction, deployed gateway behavior, companion corpus replay and live
ReleaseGuard evaluation remain unmeasured. No quality floor or gate changes.
