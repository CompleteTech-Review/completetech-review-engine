# Clean PR false-block recurrence

`cleanBlockRecurrenceReport` is a package-private, offline helper in
`@ctr/evaluation` that explains whether false blocks recur for the same clean
pull request across repeated completed evaluation runs within a pinned
evaluation group (`corpusDigest`, `agent`, `agentVersion`, `preset`,
`presetVersion`, `model` and `modelVersion`).

It snapshots the input records once and delegates receipt validation, replay
deduplication, mapping checks and per-run denominator calculations to
`cleanPrBlockingRatesReport`. Every group keeps the existing per-run fields and
published false-block rate unchanged and adds a separate `cleanBlockRecurrence`
view.

Within a pinned group, mapped cases are first collapsed to one observation per
completed run and normalized `(repository.trim().toLowerCase(),
pullRequestNumber)` identity: a PR is clean in that run only when all mapped
cases in that run are clean, and false-blocked in that run if any mapped case
false-blocks. Repeated observations across runs are then classified as:

- `excluded` when any observed run has mixed or seeded evidence (`clean: false`),
- `single_observation` when a clean PR appears in only one completed run,
- `always_blocked` when a clean PR false-blocks in every repeated run,
- `never_blocked` when a clean PR never false-blocks across repeated runs, and
- `sometimes_blocked` when a clean PR switches between blocked and unblocked.

When `cleanPullRequestCoverage.complete` is `false` (including incomplete runs
or zero completed runs), recurrence classification is withheld with
`status: 'not_measured'`, `null` counts and an empty `pullRequests` list.

This helper does not compare presets, replace the published rate, perform I/O or
establish real-agent M1 false-block rates. Supported-agent execution with
persisted per-discipline outcomes and denominators remains open under #408.
