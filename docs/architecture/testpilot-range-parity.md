# TestPilot head evidence range parity

`apps/worker/test/testpilot-range-parity.test.ts` compares the compressed ranges
returned by `assembleTestpilotHeadEvidence` with a separate line-by-line oracle.
The bounded deterministic LCOV fixture matrix includes adjacent and separated
changed ranges, overlapping per-test coverage, explicit zero-hit records, absent
file observations and missing instrumentation. The test expands every returned
range and checks each changed line and its sorted test IDs, uniqueness, the absence
of unchanged lines and agreement between covered-line totals and the oracle. It
also permutes report order and keeps a failing check at the same head in view while
asserting the evidence level remains `model_inferred`.

The fixtures use local bytes and the supported per-test LCOV report shape. No live
GitHub Checks call, test execution, report authentication or head freshness check
occurs here. The result verifies compression and attribution parity for these
synthetic cases; it does not establish production source trust, report completeness,
or reproduction of a finding. Focused execution is
`pnpm --filter @ctr/worker exec vitest run test/testpilot-range-parity.test.ts
--maxWorkers=1` after workspace dependencies are built.
