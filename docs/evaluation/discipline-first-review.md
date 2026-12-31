# First review latency by discipline

`disciplineFirstReview` in `packages/evaluation/src/discipline-first-review.ts` is
an internal offline breakdown that combines independently supplied case-to-discipline
assignments with recorded evaluation receipts, PR mappings, admission evidence, and
verified publication receipts. It does not change the package's public exports or
set a release target.

Each output group is pinned by corpus digest, agent and version, preset and version,
model and version, and discipline. Its `caseCount` denominator includes completed
recorded cases assigned to that discipline, including overlapping memberships. A
case assigned to two disciplines contributes independently to both. `missingMappingCount`
counts assigned completed cases without a PR mapping. Within each group, PR rows use
the repository and PR number as identity; their case counts and evidence statuses
come from the existing `reviewLatencyByPullRequest` rules. An admission without a
matching PR mapping is retained as unresolved evidence.

Publications must match their own run, case, corpus, configuration, and head admission.
The earliest verified publication at or before `asOfMs` is selected per binding;
retries are deduplicated by the shared first-review validator. A duration exactly at
`deadlineMs` is on time. Pending, failed, late, missing admissions, and missing PR
mappings remain distinct. Elapsed replay time is never used as publication evidence.

Inputs are caller-trusted and tenant-isolated. The helper performs no I/O and does
not authenticate assignments, receipts, admissions, or publications. Incomplete
evaluations are validated but do not contribute assigned-case denominators. The
report does not establish live GitHub delivery, a baseline, or a release condition.
