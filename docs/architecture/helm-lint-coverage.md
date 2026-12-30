# Offline Helm lint coverage evidence

`projectHelmLintCoverage` projects caller-normalized Helm lint observations against
a bounded expected check inventory. Every check has a unique identifier and a safe,
repository-relative `templates/` path. Each observation names one inventoried check
and retains only its severity, code and line/column source location. Exact duplicate
observations are removed; different outcomes at one check and source location make
the report `conflicting` rather than selecting one result.

The report is pinned to the trusted chart name and version, revision and Helm tool
version supplied by the caller. A report from another chart, revision or tool version
is rejected. Two charts can therefore use the same template path without sharing
observations. A successful state requires an explicit completed report, a nontruncated
report and explicit accounting for every expected check. Missing reports are
`unavailable`; truncated or partial reports are `incomplete`; failed invocations are
`failed`. Only complete, nonconflicting results carry `static_tool` evidence, including
completed reports with warnings or errors.

The result is stable and contains only the normalized chart identity, revision, tool
identity, coverage counts, findings and safe source locations. Raw console output and
arbitrary report fields are discarded. This module does not run Helm, execute charts,
contact a cluster, authenticate the chart/revision/tool claims, or infer lint success
from template rendering or kubeconform. Those trust and execution boundaries remain
with the caller and runtime integration.
