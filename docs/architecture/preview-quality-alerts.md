# Quality alerts preview

`/dashboard-preview/quality-alerts` is a read-only, fixture-only example. It displays
fictional acceptance-drop candidates using the shape of `AcceptanceDropCandidate`
and its `FeedbackPrecisionSeriesPoint` observations in `packages/evaluation`.
The supplied drop is expressed in percentage points. The observation times are
snapshot boundaries, not independently defined time intervals; counts include
accepted, rejected and undetermined findings, and precision excludes undetermined
findings. Each alert links to the affected agent section on the same page.

The examples also show an incomplete observation with unavailable dimensions and
precision. An empty list of supplied candidates means only that the example contains
no alerts; it does not establish a healthy real system. The preview does not call
the detector, choose thresholds, use sessions or APIs, or perform live actions.
The existing evaluation detector can compare supplied observations offline, but a
production dashboard requires authorized data and integration. The quality owner
must decide any production threshold and sample policy.
