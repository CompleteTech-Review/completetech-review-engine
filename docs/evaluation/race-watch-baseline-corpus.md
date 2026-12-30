# RaceWatch baseline corpus v1

`packages/core/test/fixtures/evaluation/race-watch-baseline-v1/corpus.json` is a
versioned synthetic corpus with a lost update and an inconsistent lock order,
each paired with a corrected example. Expected defect labels are authored in the
fixture independently of the recorded responses. The fixture states its actor
steps and schedule semantics explicitly.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/core exec vitest run test/race-watch-baseline-corpus.test.ts --maxWorkers=1
```

The test enumerates all bounded interleavings that preserve each actor's listed
step order. Under the fixture semantics, at least one lost update and one lock
deadlock are reachable; every enumerated corrected counter update reaches the
expected total, and every corrected lock schedule completes. The test separately
builds a prompt for each response case and validates recorded synthetic findings
with `RaceWatchFindingSchema`. The recorded set has one matched label, one missed
label and one spurious finding: precision is 0.5 and recall is 0.5. It also
checks that recorded findings cannot promote evidence beyond `model_inferred`.

These results validate the fixture, schedule enumerator and response-scoring
plumbing against known examples. The recorded responses are synthetic test data,
not output from a live model. The precision and recall describe this small
constructed response set; they do not measure RaceWatch detector quality, establish
a production quality floor, or gate prompt and manifest changes. There is no model
execution, code execution from fixture content, sandbox activation or live CI
evidence in this evaluation. Broader independently collected examples and an
owner-approved target remain necessary before setting a per-agent evaluation floor.
