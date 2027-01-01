# FrontendForge TypeScript diagnostic corpus v1

The fictional, versioned cases in `fixtures/evaluation/compiler-diagnostic-corpus-v1/corpus.json`
replay `evaluateFrontendTscDiagnostics` without launching TypeScript or accessing GitHub.
The corpus puts an error and warning in separate referenced projects at the same source
path and line, includes a project-wide error, and checks an already static finding, an
already runtime verified finding and an empty successful build. Partial results, missing
compiler output and failed setup each have their own case and assert both the card and
summary text.

From the repository root with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/compiler-diagnostic-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay matches newly supported finding IDs exactly and one to one. The two promoted
error findings yield 2 true positives, 0 false positives and 0 misses (precision 1,
recall 1). The warning remains model inferred, and a deliberately mistyped ID yields
1 true positive, 1 false positive and 1 miss (precision 0.5, recall 0.5). A separate
assertion checks that newly promoted findings never exceed `static_tool` and that
existing stronger evidence is preserved. Stale TypeScript version and head cases are
rejected outside the measured set.

This is a synthetic local replay of the projection, not a measure of real project
quality or live CI. It does not set external corpus results, thresholds or release gates.
