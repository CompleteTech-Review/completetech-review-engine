# Helm Job suspend changes

`compareHelmJobSuspendChanges` compares caller-decoded `spec.suspend` values on
`batch/v1` Job documents associated with a `helm-render-inventory` projection.
Jobs are retained by namespace and resource name, so document ordering and
template movement do not break matching. Added Jobs are ignored. CronJobs and
their embedded Job templates are outside the comparison.

An omitted `suspend` field is interpreted as Kubernetes' default `false`; a
missing document observation or a present non-boolean value is unresolved.
Only a retained Job changing from false to true is reported. A resumed Job and
a Job already suspended in the prior render do not produce a change. Each
finding carries the before and after template path and document index.

Both inventories must be complete and the caller-provided render contexts must
match. Duplicate Job identities make the comparison inconclusive because a
unique prior document cannot be selected safely. The result describes a static
manifest change with a `static_tool` evidence ceiling. It does not establish
completed work, cluster state, or operator intent, and it does not execute Helm.
