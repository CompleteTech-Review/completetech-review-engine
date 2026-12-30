# Offline scoping release comparison

Run a deterministic comparison of two assessor supplied replay files against one local scoping corpus. The runner does not execute an interview, inspect interview text, contact a provider, or write to a release system. Fixture versions and every case outcome must validate against the shared corpus.

From the workspace root, use the TypeScript workspace runner:

```bash
pnpm --filter @ctr/evaluation exec tsx src/scope-release-gate-runner.ts \
  --corpus ../../fixtures/evaluation/scoping-v1/corpus.json \
  --baseline /local/baseline-replay.json \
  --candidate /local/candidate-replay.json \
  --tolerance /local/tolerance.json \
  --baseline-release release-1.2.0 \
  --candidate-release release-1.3.0 \
  --rubric-id scope-rubric-v2
```

Replay files use the `ScopingReplay` JSON shape: a fixture version and case outcomes with explicit completion, rounds, requirement labels and contradiction labels. The tolerance file is version 1 and supplies nonnegative `maxAdverseChange` values for `contradictionsCaught`, `requirementCoverage` and `roundsToCompletion`. These limits are caller supplied; this report does not approve a rubric or release policy.

Output is one JSON report on stdout. Each metric includes baseline and candidate numerator, denominator and score, signed change, and status. The case breakdown lists gained and lost requirement IDs and contradiction IDs for each case, so offsetting label changes remain visible when the weighted aggregate rate is unchanged. Exit status is zero only for a complete within-tolerance comparison. A measured regression or an incomplete, incomparable comparison exits nonzero and includes its comparison status. Invalid JSON, invalid labels, mismatched fixture versions, invalid arguments, oversized files, and execution errors produce a separate generic invalid-input report and exit nonzero.

Each input file is bounded to 1 MiB and opened as a regular file without following symlinks. Corpus and replay validation is performed by the existing loaders and scorer. This is reproducible local reporting over supplied labels; it does not establish the truth or provenance of those labels, activate a CI gate, include participant data, or make a release decision.
