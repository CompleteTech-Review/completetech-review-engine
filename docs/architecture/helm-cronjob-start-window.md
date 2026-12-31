# Offline Helm CronJob start-window evidence

`compareHelmCronJobStartWindows` compares normalized CronJob documents from two
renders of the same chart name and version. The caller supplies a minimum
recovery window in seconds for each CronJob namespace and name. A finding is
emitted only when a CronJob present in both complete inventories changes from an
absent or sufficient `startingDeadlineSeconds` to an explicit value below the
budget. Equality meets the requirement. A reduction that remains at or above the
budget does not produce a finding.

An absent deadline remains distinct from zero: absence represents no explicit
starting deadline in this input, while zero is a configured value and can be
below a positive budget. Suspended CronJobs are skipped. Matching uses namespace
and name, so equal names in different namespaces remain separate. Conflicting
budgets for one identity produce a diagnostic, make the overall status inconclusive,
and suppress conclusions for that CronJob while retaining independent findings.
Findings retain the prior and current template path and document index,
the minimum budget, and the configured seconds. Results use the deterministic
`helm-cronjob-start-window/v1` schema and are capped at `static_tool` evidence.

Inputs are caller-normalized and limited to 10,000 templates, documents, and
requirements, with restricted identifiers and relative source paths. Both
inventories must be complete and have equal chart identities before any finding
is returned. This helper does not render Helm, interpret cron expressions,
estimate a controller polling interval, evaluate `activeDeadlineSeconds` or
other job execution deadlines, call a Kubernetes controller, or prove that a
missed schedule will execute. The caller owns render completeness, chart identity,
normalization, and the appropriateness of each supplied recovery budget.
