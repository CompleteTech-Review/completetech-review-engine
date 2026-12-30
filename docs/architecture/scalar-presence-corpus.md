# Protobuf scalar presence corpus v1

The versioned synthetic corpus at `fixtures/evaluation/scalar-presence-corpus-v1/corpus.json` replays caller-decoded before and after inventories through `diffProtobufFieldPresence`. Labels identify a finding by the exact fully qualified message name and field number; field names are intentionally not part of identity, so a pure rename still matches. The cases cover an optional proto3 scalar losing its synthetic oneof, a rename, equal field numbers in different packages, repeated scalars, a message field, and a scalar type change.

Replay command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/scalar-presence-corpus.test.ts --maxWorkers=1
```

The measured cases produce 3 true positives, 0 extra labels, and 0 missed labels: precision 1.0 and recall 1.0. A deliberately wrong field-number label produces 0 true positives, 1 extra, and 1 miss, confirming exact one-to-one scoring. Cases with unavailable syntax and an incomplete message are tracked separately as coverage limitations; they make the comparator inconclusive and are excluded from the measured precision and recall.

These are synthetic, normalized descriptor observations. Results evaluate the comparator against these labels only. They do not demonstrate descriptor extraction quality, compatibility for actual generated API users, or wire compatibility. Presence findings describe source-level caller semantics and do not infer wire breakage. External corpora, thresholds, and release gates are outside this replay.
