# Queued review estimate on check creation

`createAggregateCheckLifecycle` accepts an optional `queuedEstimate` bound to the
exact `runId` and `headSha`, plus the caller-supplied `maxChangedLinesAuto` limit.
When present, it snapshots the quote fields, validates and formats them with
`presentReviewQuote` from `@ctr/core`, and attaches a copied `{ title, summary, text }`
`output` to the initial `queued` check-run creation request. Later caller mutation
of the supplied quote object does not affect the queued output. When omitted, the
queued creation request keeps the existing shape without an `output` field.

Mismatched `runId`, stale `headSha`, invalid or inconsistent v1 quote values, and
invalid automatic line limits throw `CheckRunLifecycleError('configuration', ...)`
before any writer call is made.

In `@ctr/github-app`, `CheckRunCreate` accepts an optional `output` field.
`createCheckRunClientInternal` validates `title`, `summary`, and `text` bounds and
projects only those three supported fields onto the POST body. Unsupported extra
properties are stripped, invalid outputs fail before any HTTP call, and omitting
`output` preserves the existing wire shape.

## Verification scope and remaining limits

- Unit tests use a recording `CheckRunWriter` and a synthetic `fetch` transport.
- No live GitHub API calls were executed.
- Pricing, monetary conversion, preset factor approval, and trigger authorization
  remain outside this slice and require owner/policy decisions.
- Publication confirmation before execution and dashboard quote delivery remain
  outside this slice.
