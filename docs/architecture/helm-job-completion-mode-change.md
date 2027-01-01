# Helm Job completion mode changes

`compareHelmJobCompletionModeChange` compares caller-resolved effective completion modes for retained `batch/v1` Jobs and CronJobs across comparable, complete offline Helm renders. It reports direct Job updates separately from CronJob job-template edits, and includes the before and after template path and document index on each change.

The comparison uses API version, kind, name, and namespace as resource identity. Relocating a resource between template documents does not create a mode change. A change to completions or parallelism alone is outside the compared observation and produces no finding. Equal names across kinds or namespaces remain independent.

The caller supplies an explicitly resolved `Indexed` or `NonIndexed` effective mode. Missing observations and contradictory explicit observations are returned as uncertainty. Partial renders and unequal render contexts return stable `static_tool` diagnostics without comparing resources. Findings and diagnostics have an evidence ceiling of `static_tool`.

This check does not infer Kubernetes defaults, make API calls, or predict actual controller behavior. The local synthetic corpus scores resource identities, source-document pairs, and uncertainty separately; these local scores are regression evidence, not an external quality floor. External evaluation floors remain open for the evaluation owner to establish.
