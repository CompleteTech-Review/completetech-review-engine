# Offline Helm Job pod restart policy evidence

`compareHelmJobPodRestartPolicy` compares caller-normalized `batch/v1` Jobs and
CronJobs retained across two render revisions. It reports a policy loss only
when the earlier pod template had an allowed restart policy and the later
template does not. A Job reads `spec.template.spec`; a CronJob reads
`spec.jobTemplate.spec.template.spec`. Findings include the later render's
template path, document index, and exact `restartPolicy` field path.

## Input and comparison contract

Each revision supplies chart name and version, a render revision identifier,
render completeness (`complete`, `incomplete`, or `failed`), and bounded
templates with repository-relative paths and normalized resource documents.
Documents use the `helm-render-inventory` identity convention: document index,
API version, kind, name, and optional namespace. Only `batch/v1` Job and CronJob
records are assessed; other resources, including Deployments, are ignored.
Matching uses namespace, kind, and name. Duplicate source coordinates are
invalid input; duplicate resource identities are diagnosed as ambiguous and
not compared. Both revisions must name the same chart. An incomplete or failed
render yields a `render-unavailable` diagnostic and no findings.

For either resource, `Never` is allowed. `OnFailure` is allowed only when the
pod template does not contain `podFailurePolicy`. `Always`, an omitted
`restartPolicy` (which defaults to `Always`), and `OnFailure` alongside a
`podFailurePolicy` are disallowed. Missing pod-template structure or an
unrecognized explicit policy is diagnosed and not compared. Newly invalid
resources are not policy-loss findings because no earlier allowed setting
exists.

## Limits

The helper validates at most 10,000 templates and 10,000 documents per revision.
Output carries a `static_tool` evidence ceiling. It does not render Helm, parse
YAML, authenticate render provenance, determine whether inventories are
complete, contact a cluster, or evaluate admission behavior. Callers must
provide normalized documents from the intended render revisions and establish
their provenance and completeness.
