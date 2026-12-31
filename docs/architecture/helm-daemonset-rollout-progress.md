# Helm DaemonSet rollout progress

`assessHelmDaemonSetRolloutProgress` evaluates caller-normalized DaemonSet
strategy records against one `helm-render-inventory` projection. Every record is
bound to that projection's render revision and resource identity. Findings and
unassessed results retain the template path and document index from the render.

For a RollingUpdate strategy, Kubernetes defaults are applied when fields are
omitted: `maxSurge` is zero and `maxUnavailable` is one. Integer allowances are
used directly. Percentage allowances are rounded up independently, following
DaemonSet rolling update semantics. Percentages require a positive, known desired
node count. A finding is emitted only when the effective surge and effective
unavailability allowances are both zero. OnDelete strategies and percentages
without a known fleet size are left unassessed.

The analyzer is bounded to 10,000 resources and records. It rejects duplicate or
unmatched workload records, revision mismatches, invalid identities and malformed
allowances. Incomplete or failed renders produce no findings. Output contains
resource identity and source attribution, not arbitrary input fields. Its
`static_tool` evidence ceiling describes rendered configuration only; it does not
establish node readiness, rollout activity or deployment success.
