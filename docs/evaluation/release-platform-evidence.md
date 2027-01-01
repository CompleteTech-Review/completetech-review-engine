# ReleaseGuard platform evidence replay v1

`fixtures/evaluation/release-platform-evidence-v1/corpus.json` defines a
synthetic matrix with one identical normalized JUnit identity on Linux, Windows
and macOS. Three rotations move the single failure among runners while keeping
each rotation at one failure; the other runners pass or skip. Hand labels identify
the eligible finding and its expected platform. The replay compares these pairs
one to one, and checks report indices against the caller's actual report order
after shuffling both reports and findings.

The three eligible labels yield 3 true positives, 0 false positives and 0 false
negatives: local precision is 1.00 (3 / 3) and recall is 1.00 (3 / 3). Complete
missing-platform discovery, conflicting observations on one platform, and a
stronger existing evidence level are checked as valid non-promotions. Incomplete
discovery is indeterminate and is kept out of both scoring denominators. The
contradictory artifact-owner inventory is checked separately as rejected
provenance.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/release-platform-evidence.test.ts --maxWorkers=1
```

This measures only the local offline evaluator against synthetic, already
normalized reports. It does not execute builds, upload artifacts, discover
platforms, authenticate owners, validate real finding-to-test relationships, or
establish live ReleaseGuard quality. The production evaluator, external corpora
and owner-approved evaluation floors are unchanged; setting an evaluation floor
remains an owner decision.
