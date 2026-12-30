# Helm CronJob suspension changes

`compareHelmCronJobSuspension` compares caller-normalized `batch/v1` CronJob
inventories from two `helm-render-inventory` projections. It matches resources by
kind, namespace, and name, so document order and template path can change without
changing identity. Findings retain the template path and document index from each
render. Only a confirmed transition from `suspend: false` to `suspend: true` is
reported; a resumed schedule, an already suspended schedule, and a replacement name
do not count as a newly suspended CronJob.

The caller supplies spec observations bound to template paths and document indexes.
A present observation with an omitted `suspend` field means the field was confirmed
omitted and uses Kubernetes' default of `false`. A missing observation means spec
metadata is unavailable, which is reported as unassessed. Duplicate CronJob
identities are listed with their source locations and excluded from comparison.
Incomplete or failed renders make the comparison inconclusive.

This is a local structural comparison of normalized input. It does not execute
Helm, infer schedule intent, establish that a schedule was missed, or provide
runtime evidence about deployed workloads. Its evidence ceiling is `static_tool`.
