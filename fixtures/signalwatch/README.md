# SignalWatch telemetry fixture

Run the verifier and its tests from the repository root with Node.js 24.

```sh
node fixtures/signalwatch/verify.mjs
node --test fixtures/signalwatch/verify.test.mjs
```

The verifier defaults to [complete.json](complete.json). Pass one local JSON file to try
another synthetic capture. Exit status 0 means the structure passed, 1 means it failed
validation, and 2 means the invocation or JSON input was invalid. Standard output
contains a JSON result with diagnostic paths. Diagnostics omit input values.

The fixture models one successful review with one mock model call, in capture order.
It verifies the structured log sequence, finished spans, run and tenant correlation,
counter values, and the agreement between model token counts and the histogram.
The record shape comes from [ReviewTelemetry](../../packages/review/src/telemetry.ts)
and the [mock review pipeline](../../packages/review/src/pipeline.ts). The file and
test data use fictional identifiers and fixed timestamps.

Passing this fixture demonstrates a local structure check for #123. Tier 0 tool
qualification, CI and runtime evidence, and the specialist manifest remain separate
acceptance work under the issue.
