# Tier 1 normalizer location consistency

`packages/evidence/test/tier-one-location-consistency.test.ts` exercises the
existing JUnit, Vitest JSON and coverage normalizers against one synthetic
checkout and one changed-file diff. JUnit and Vitest carry equivalent test
locations at both ends of two changed ranges and in the gap between them. The
same reports include a location in an unchanged file and a skipped test with
no line. Assertions compare canonical paths and the normalizers' change match
labels. Coverage is normalized separately for the changed file and preserves
covered, explicitly uncovered and uninstrumented ranges as distinct spans.

The fixture also puts a failing JUnit test on a covered line, with a neighboring
changed line absent from the coverage records. Its failed status remains a test
result; coverage does not change that outcome or fill the missing observation.
All three adapters reject an absolute path outside the supplied synthetic
repository root.

Replay locally after workspace dependencies are installed:

```bash
pnpm --filter @ctr/evidence exec vitest run test/tier-one-location-consistency.test.ts --maxWorkers=1
```

This is offline synthetic evidence for path and line mapping behavior in the
supported input shapes. It does not run a test producer, authenticate report
provenance, establish report completeness, inspect a real checkout or diff, or
prove that any report corresponds to a GitHub run. Tier 1 provenance in the
fixture is supplied by the test caller and is not established by normalization.
