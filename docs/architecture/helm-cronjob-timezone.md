# Helm CronJob timezone comparison

`compareHelmCronJobTimeZones` compares caller supplied normalized data for two
complete renders of the same chart name and version. A CronJob is paired by
namespace, kind, and name. Each render carries its chart identity, render
revision, template path, and document index; findings return both source
locations so a caller can trace declarations across template moves.

The comparison reports a timezone change or removal only when the cron schedule
string is equal in both renders and the prior extraction says `present`. An
explicit `absent` value is different from `unknown`: absence can confirm a
removal, while unknown extraction produces an unassessed observation. New or
removed CronJobs, changed schedules, and unchanged timezone declarations do not
produce timezone change findings. Duplicate identities in either render are
ambiguous and produce a diagnostic without a finding. Incomplete or failed
renders likewise produce no findings.

Input collections are limited to 10,000 templates and 10,000 documents per
render, with bounded identifiers, paths, schedules, and timezone strings.
Results are sorted deterministically and capped at `static_tool`. This module
consumes normalized synthetic evidence only. It does not run Helm, parse raw
YAML, validate timezone names, infer a controller's local timezone, calculate
next run times, contact a cluster, or establish the authenticity of render
provenance. Render acquisition and extraction correctness remain the caller's
responsibility.
