# Suite dashboard delivery contract

The dashboard preview uses a shared synthetic delivery fixture at
`fixtures/evaluation/suite-dashboard-contract-v1/deliveries.json`. The evaluation
contract test generates a complete pre-release delivery and a partial nightly
delivery with duplicate and unfinished runs, then compares the producer output to
that fixture. The web contract test independently loads the same JSON, validates
it with the dashboard parser, and renders it. Neither package imports application
code from the other.

Metric groups retain the producer's grouping dimensions: corpus digest and the
configuration digests represented in that group. Their completed run counts must
sum to the report's `completedRuns`. The parser returns its existing safe error
view if those counts disagree. A complete suite has notification status
`not-needed`; a partial suite has `sent` or `failed`. Notification delivery remains
separate from evaluation status, so a failed notification does not change a partial
evaluation's status. The producer sends no failure notification for a complete
suite.

The fixture includes unavailable (`null`) quality rates and measured zero rates.
It also exercises a failed notification independently from the nightly suite's
partial evaluation result. Its receipts and metrics are synthetic and offline; the
fixture does not claim a scheduled run, external delivery, or quality gate result.
