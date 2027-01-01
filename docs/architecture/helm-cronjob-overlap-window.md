# Helm CronJob overlap window comparison

`compareHelmCronJobOverlapWindow` is an internal offline helper for comparing
configured `batch/v1` CronJob active deadlines and explicitly supplied fixed
schedule intervals across normalized Helm renders. Matching uses
`(namespace, name)`, as in the active window comparator.

For effective `concurrencyPolicy: Allow` (including the Kubernetes default when
omitted), the bounded maximum number of scheduled starts in the configured
active window is `floor(activeDeadlineSeconds / intervalSeconds) + 1`. The
window includes the start at time zero and a start exactly on the deadline.
An emitted finding means this configured maximum increased between revisions;
it does not establish that any job was created, started, or ran concurrently.
The finding includes both exact durations, signed differences, and template
path/document index sources for both revisions. A newly introduced Allow
window is compared against no prior configured window.

Only positive safe integer deadlines and caller supplied positive safe integer
fixed intervals are accepted. An optional interval schedule must exactly match
the rendered schedule. Schedules are never parsed; variable calendar schedules
without a trusted fixed interval remain unknown. Missing deadlines, missing or
invalid intervals, malformed policies, duplicate identities, and incomplete
renders cannot support a finding. `Forbid` is left to
`compareHelmCronJobActiveWindow`; this helper does not claim a forbidden job
would run concurrently. `Replace` is also outside this Allow-only calculation.

Input size is bounded to 10,000 templates, documents, and interval entries.
This is static configuration evidence only, capped at `static_tool`; it does not
inspect a cluster or infer historical execution times.
