# SignalWatch log emission regression corpus v1

Each JSON fixture is one retained producer replay through
`compareStructuredLogEmissionRegressions`, comparing the versioned
`signal-log-contract-1.0.0` and `signal-log-contract-2.0.0` inventories. The
observations and field values are synthetic normalized declarations; replay does
not emit telemetry or inspect a repository checkout. Expected diagnostic labels
are fixture data and are compared with computed results by the evidence test.

The seeded case has two request call sites that newly violate the tightened
`status` type, plus a pre-existing `legacyTag` error at both positions. A valid
`worker.status` shares the source position and field name, demonstrating that
diagnostic identity includes event. The corrected case uses the revised numeric
emission, and the independent clean case covers separate valid call sites and an
optional field addition. The partial inventory case verifies that diagnostics
remain inconclusive when inventory completeness is unknown.

Run from the repository root with Node 24 and installed dependencies:

```sh
pnpm --filter @ctr/evidence exec vitest run test/log-emission-corpus.test.ts --maxWorkers=1
```

This measures only exact static diagnostics on this small fixture set. It does
not establish extraction quality, live SignalWatch behavior, real telemetry
coverage, or a production evaluation floor. An owner must approve any floor and
the external evaluation gate remains unchanged.
