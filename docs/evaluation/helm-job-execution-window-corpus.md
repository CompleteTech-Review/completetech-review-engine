# Helm job execution window corpus v1

This synthetic corpus evaluates the loss of scheduled execution separately from
the loss of execution time. It runs the production
`compareHelmCronJobSuspension` and `compareHelmJobDeadlineDrift` helpers against
normalized observations from one fictional release. The release includes
distinct CronJobs and Jobs, two CronJobs with the same name in different
namespaces, and an unchanged companion Job.

Gold findings are matched one to one by helper, finding code, resource kind,
name, namespace, and both source references. A finding can satisfy only one
label. Precision is matched findings divided by emitted findings; recall is
matched findings divided by labels. The current positive cases score precision
1.0 and recall 1.0 (5/5 exact matches).

The labels cover a CronJob newly suspended from explicit `false` and from a
confirmed omitted `suspend` field, a newly imposed finite Job deadline, and a
shortened finite deadline. Clean behavior includes a resumed CronJob, an unchanged CronJob with
the same name in another namespace, unavailable CronJob spec metadata, a
removed deadline (scored as its own category), an unchanged companion Job,
failed/incomplete renders, and incomparable render contexts. Clean cases must
emit no definite regression; their false positive count is zero.

Deadline removals are asserted separately and do not count as regressions in the
precision/recall score. The matching rule requires an exact normalized resource identity and both
before/after source references. Suspension matches by kind, namespace, and
name; deadline drift additionally matches API version. Source references are
part of gold labels so a correctly named finding from the wrong render location
does not count.

These are synthetic offline checks, not Helm executions or cluster observations.
The helpers depend on caller-normalized input and cannot establish that a
schedule was missed or that a Job failed at runtime. Missing observations remain
unassessed. A CronJob does not imply a child Job: the corpus labels only
resources explicitly present in the render inventory. The score is specific to
these five positive labels and the included clean cases; it is not a calibrated
per-agent floor or evidence for the blocked companion-repository harness.
