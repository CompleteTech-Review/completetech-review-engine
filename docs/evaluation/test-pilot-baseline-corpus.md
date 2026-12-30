# TestPilot line-map baseline corpus

`fixtures/evaluation/test-pilot-baseline-v1/corpus.json` contains three local synthetic heads: a seeded changed-function case with overlapping LCOV and Cobertura, its corrected head, and a clean head with no reports. Labels were authored independently from the expected line-map contract. The focused test invokes the production `buildTestpilotLineMap` helper for each case and requires a one-to-one match for test-to-line memberships, explicit zero-hit lines, and unknown partitions. The seeded case includes an absent file and missing instrumentation; the no-report case labels its changed line unknown and produces no test-failure evidence.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/test-pilot-baseline-corpus.test.ts --maxWorkers=1
```

Measured result: 6 expected test-to-line associations, 6 observed, precision 1.00, recall 1.00, 0 extras, and 0 misses. The test also verifies that omitting a case or changing a test ID label fails the one-to-one comparison.

These counts describe only the synthetic local corpus and helper output. They do not claim test execution, live GitHub behavior, trusted report provenance, completeness of real coverage, an authoritative per-agent quality floor, or a CI regression gate. Selecting a floor and connecting this corpus to the broader evaluation harness remain owner and integration work.
