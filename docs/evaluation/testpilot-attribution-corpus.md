# Testpilot exact attribution replay

`packages/evidence/test/fixtures/evaluation/testpilot-attribution-corpus-v1/corpus.json` is a synthetic, versioned fixture with one changed head. Its independently authored labels cover per-test memberships, explicit zero-hit observations, missing instrumentation, and a changed file absent from both reports. LCOV and Cobertura reports overlap on line 10, so two tests own that same changed line.

The replay invokes `buildTestpilotLineMap` directly. It checks the union line total separately from exact test-to-line memberships, then compares uncovered and unknown cases one to one. Membership precision is true positives divided by true positives plus extras; recall is true positives divided by true positives plus misses. The baseline has 3 true positives, 0 extras, and 0 misses, for precision 1.00 and recall 1.00. A perturbed test identity produces 2 true positives, 1 extra, and 1 miss, for precision 0.67 and recall 0.67. A report bound to another head causes the entire invocation to reject.

Focused command:

```bash
pnpm --filter @ctr/evidence exec vitest run test/testpilot-attribution-corpus.test.ts --maxWorkers=1
```

This replay measures local helper behavior against synthetic coverage only. It does not measure test execution or real report trust, and it does not set an agent floor or CI gate.
