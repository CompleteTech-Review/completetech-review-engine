# Protobuf number swap corpus

Run the offline replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/protobuf-number-swap-corpus.test.ts
```

The version 1 synthetic corpus supplies caller-normalized before and after
inventories to the real `diffProtobufFieldRenumbering` helper. It covers a
retained field moving to an unused number, both independently counted sides of
a field-number swap, the same short message name in distinct qualified
messages, moved source lines, a type-only edit, unchanged fields, and
incomplete message and inventory inputs. Expected observations are authored in
the fixture and matched exactly on qualified message, transition kind, field
name, and before/after numbers. Diagnostics for the incomplete case are also
checked.

The replay reports exact-label precision and recall, where an unexpected
observation is a false positive and an expected observation without a matching
actual label is a miss. The checked corpus yields 5 true positives, 0 false
positives, 0 misses, precision 1.0, and recall 1.0. A deliberately changed
expected transition kind exercises the scorer and yields 4 true positives, 1
false positive, 1 miss, precision 0.8, and recall 0.8.

This is a small synthetic local corpus, not a sample of real protobuf
repositories. It evaluates the helper on normalized inventories; it excludes
parsing `.proto` source, authenticating or binding revisions, production
behavior, official gates, companion repositories, and any claim about
real-world prevalence or general accuracy. Incomplete inventories can still
produce labeled observations, but the helper marks those results inconclusive.
