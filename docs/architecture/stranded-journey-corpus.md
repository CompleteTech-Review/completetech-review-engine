# Stranded journey reachability corpus

`fixtures/evaluation/stranded-journey-corpus-v1/corpus.json` is a versioned,
offline corpus for `compareJourneyTerminalReachability`. Its six synthetic cases
cover loss of a cycle's last terminal exit, an indirect recovery route, an
unreachable ring, a pre-existing trapped component, reused state IDs across two
flows, and an unavailable inventory alongside a complete clean path.

The expected labels were recorded independently in each fixture case. A label is
the flow ID plus the exact sorted member set of one reported cyclic component.
Replay matches labels one to one, so duplicate observations cannot inflate
precision or recall. The aggregate local result is 2 true positives, 0 false
positives and 0 misses (precision 1.0, recall 1.0). A deliberately incorrect
flow label is scored as 0 true positives, 1 false positive and 1 miss (precision
0.0, recall 0.0).

The replay also checks each witness is closed, every consecutive pair is an edge
in the head flow, and reversing flow, state and edge order preserves findings and
witnesses. The incomplete flow is explicitly marked unavailable and evaluated
separately from the complete clean flow in its case.

Run the replay from the repository root with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/stranded-journey-corpus.test.ts --maxWorkers=1
```

This is a local synthetic evaluation only. It does not measure external corpora
or set thresholds or release gates.
