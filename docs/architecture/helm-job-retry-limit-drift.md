# Offline Helm Job retry limit drift

`compareHelmJobRetryLimitDrift` compares caller-decoded `batch/v1` Job and
CronJob job-template retry fields across two render snapshots. A retained
workload is matched by API version, kind, explicit namespace and name, so
template ordering and document indexes do not determine identity. A finding is
emitted only when both snapshots explicitly provide `backoffLimit` and the
after value is lower; each value includes its template path and document index.

The comparison does not supply Kubernetes defaults, infer a minimum retry count,
or claim that a Job failed at runtime. A missing field on either side gives no
finding because the effective default is outside this evidence. Workloads with
`backoffLimitPerIndex` on either side produce an unsupported-semantics
diagnostic and are excluded from the scalar comparison. Failed or incomplete
render inputs produce an inconclusive result and no findings. Findings and
diagnostics are bounded to the 10,000-workload input limit and capped at
`static_tool` evidence.

This helper accepts normalized decoded values; it does not parse YAML, execute
Helm, authenticate render provenance, contact a cluster, or establish observed
Job outcomes. The caller remains responsible for extracting the correct Job
field or CronJob `jobTemplate.spec` field and marking render completeness.
