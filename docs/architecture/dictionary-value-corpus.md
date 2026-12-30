# ModelGuard dictionary value corpus v1

The versioned synthetic corpus at `fixtures/evaluation/dictionary-value-corpus-v1/corpus.json` replays `compareModelOutputMapValues` against object dictionaries nested inside response objects. It covers a changed primitive `additionalProperties` type, removal of an additional properties value schema, a dictionary becoming closed, a declared field changing beside an unchanged map, and a literal dotted property alongside the equivalent looking two segment path.

The replay labels diagnostics by kind and property segment array. A one to one exact label match measures precision and recall across the supported cases. The current local corpus has 3 true positives, 0 false positives, and 0 misses (precision 1, recall 1). A deliberately incorrect path label produces 0 true positives, 2 false positives, and 1 miss. These scores describe only this small synthetic corpus; they do not set external corpus thresholds or release gates.

Reference and pattern property cases each contain an otherwise valid changed dictionary, then introduce an unsupported schema shape elsewhere in the response. The comparison must be inconclusive with only the inconclusive diagnostic and no partial map score.

Run the replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/dictionary-value-corpus.test.ts --maxWorkers=1
```

The comparator remains bounded and offline. The corpus does not resolve references, establish full schema compatibility, or represent an external evaluation set.
