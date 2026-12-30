# RaceWatch detector pair corpus v1

`packages/evidence/test/fixtures/evaluation/racewatch-detector-pair-corpus-v1/corpus.json`
contains six versioned, synthetic cases for `assessRaceWatchFindings`. Each case
pins promotion expectations by finding fingerprint. The Go race detector and
ThreadSanitizer profile inputs are generated from the same repository paths,
coordinates, modes, fingerprints, and case expectations; only their detector source
identifiers and tool names differ.

The corpus covers two findings sharing one access, two reports that collectively
mention both target sites but never as one pair, reversed access order, a changed
access mode, failed collection, and a clean control. The replay test maps each
profile's synthetic source identifiers back to the same repository coordinates and
checks parity after normalization. Duplicate corroborating reports are also checked
against one-to-one promotion scoring.

## Run locally

From the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/racewatch-detector-pair-corpus.test.ts --maxWorkers=1
```

## Measured local results

The pinned expected set contains three promotions: both findings in the shared
access case and the reversed-order finding. The other cases expect no promotion.
For both normalized tool profiles, replay produced 3 true positives, 0 false
positives, and 0 false negatives. Precision is 1 (`3/3`) and recall is 1 (`3/3`).
The test requires exact agreement between the Go and ThreadSanitizer promotion sets.
Duplicating the corroborating report preserves the assessor's two unique promoted
findings. Feeding duplicate promoted keys to the one-to-one scorer yields 2 true
positives, 2 false positives, and 0 false negatives (precision `2/4`, recall
`2/2`), so duplicate predictions cannot inflate the score.

These measurements describe only the authored synthetic observations and this
assessor replay. They do not measure real detector quality, execute fixture code,
collect detector output, or establish a production threshold. The wider issue
acceptance work for seeded concurrency defects and clean pull requests, companion
evaluation harness replay, and an owner-approved per-agent floor and regression
gate remain open; the issue lists these as dependent work.
