# SignalWatch structured log baseline corpus v1

This local synthetic corpus runs `validateStructuredLogContract` against the pinned
`signal-log-contract-1.0.0` fixture contract. It includes a seeded head with missing
required fields, a type mismatch, an extra field, an unknown event and a dynamic
unknown value; clean and corrected heads cover valid declarations and optional field
omission. Labels independently specify diagnostic code, event, source path and line,
and field where applicable. Values are synthetic and no telemetry is emitted.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/signal-watch-baseline-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The test requires every case ID and matches complete diagnostics one to one within
each case. A missing case, extra diagnostic, missed label or changed label fails;
the test also moves a label deliberately and verifies that it creates an extra and a
miss. Across confirmed diagnostics, the measured result is 6 true positives, 0
extras and 0 misses, with precision 1 and recall 1. Dynamic unknown values are
counted separately: 1 true positive, 0 extras and 0 misses, with precision 1 and
recall 1. There is also 1 separately reported unknown-event diagnostic. Optional
field omission and the clean and corrected heads produce no diagnostics. A synthetic
canary value is absent from serialized diagnostics and generic validation errors.

This is a narrow offline deterministic check of the existing helper on synthetic
normalized declarations. It does not measure extraction, snapshot binding, review
quality, the full SignalWatch agent, promtool, real telemetry or live services. The
companion evaluation repository, owner-set quality floor and CI regression policy
remain open and are not established by these counts.
