# Quality alerts preview

`/dashboard-preview/quality-alerts` is a read-only, fixture-only example. It displays
fictional acceptance-drop candidates using the shape of `AcceptanceDropCandidate`
and its `FeedbackPrecisionSeriesPoint` observations in `packages/evaluation`.
The supplied drop is expressed in percentage points. The observation times are
snapshot boundaries, not independently defined time intervals; counts include
accepted, rejected and undetermined findings, and precision excludes undetermined
findings. Each alert links to the affected agent section on the same page.

When the current observation has a complete agent, preset, provider, model,
revision and observation time that uniquely matches the shared quality preview
fixture, and its `findings`, `accepted`, `rejected`, `undetermined` and
`precision` values all match that observation exactly (so `0` and `null`
precision remain distinct), the alert also links to that exact per-agent trend
row on `/dashboard-preview/quality`. Trend row IDs are derived from the full
identity, including the timestamp, so another model or revision for the same
agent cannot receive the link. Missing dimensions, absent observations,
duplicate identities and mismatched counts or precision do not produce a trend
link; the alert, its local finding details and the separate affected-agent link
remain readable on the page. The shared examples include two models for the
security agent to demonstrate this distinction.

The examples also show an incomplete observation with unavailable dimensions and
precision. An empty list of supplied candidates means only that the example contains
no alerts; it does not establish a healthy real system. The preview does not call
the detector, choose thresholds, use sessions or APIs, or perform live actions.
The existing evaluation detector can compare supplied observations offline, but a
production dashboard requires authorized data and integration. The quality owner
must decide any production threshold and sample policy.
