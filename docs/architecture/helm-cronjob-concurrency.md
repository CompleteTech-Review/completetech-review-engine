# Offline Helm CronJob concurrency policy comparison

`compareHelmCronJobConcurrency` is an internal `@ctr/evidence` helper that
compares declared `spec.concurrencyPolicy` values on retained `batch/v1`
`CronJob` resources across two caller-normalized Helm render revisions.

## Input contract

- Both `before` and `after` supply `chart` (`name` and `version`),
  `renderRevision`, `completeness` (`'complete' | 'incomplete' | 'failed'`), and
  `templates` (`path` and `documents`).
- Each document follows the Helm inventory conventions (`documentIndex`,
  `apiVersion`, `kind`, `name`, optional `namespace`). `spec` is optional on
  `batch/v1` `CronJob` documents and ignored on all other resources.
- Both revisions must have the same `chart.name`. Template paths, identifiers,
  and document coordinates are validated with the same bounds (`10000` limit) and
  duplicate `(templatePath, documentIndex)` coordinates within a revision are
  rejected as invalid input.

## Comparison semantics

- Matching uses `(namespace, name)` across revisions so identical names in
  different namespaces (or with an omitted namespace) stay distinct.
- When both renders are `complete`, an omitted `spec.concurrencyPolicy` uses the
  Kubernetes documented default of `Allow`, and the output records
  `beforeDefaulted` / `afterDefaulted`.
- Only declared behavior changes are reported. Unchanged policies (including
  omitted versus explicit `Allow`), non-`batch/v1` `CronJob` resources, and
  unretained CronJobs produce no change entries.
- Changes are classified into:
  - `concurrency-policy-changed-to-allow` (move from `Forbid` or `Replace` to
    `Allow`),
  - `concurrency-policy-restricted-from-allow` (move from `Allow` to `Forbid` or
    `Replace`), and
  - `concurrency-policy-changed-between-forbid-and-replace` (`Forbid` ↔
    `Replace`).
- Each change carries both `beforeSource` and `afterSource` template
  coordinates (`templatePath` and `documentIndex`).
- Incomplete or failed renders return no changes and a `render-unavailable`
  diagnostic. Duplicate `batch/v1` `CronJob` identities within either revision
  produce `ambiguous-cronjob-identity` diagnostics with sorted locations and are
  skipped. Unknown `concurrencyPolicy` values produce
  `unknown-concurrency-policy` diagnostics without emitting changes.
- Output `changes`, `diagnostics`, and duplicate `locations` are sorted
  deterministically.

## Limits and evidence ceiling

Every change, diagnostic, and result is capped at `static_tool`. This helper is
offline and operates strictly on caller-supplied normalized manifests. It does
not run Helm, authenticate inputs, inspect clusters, simulate CronJob schedules,
execute workloads, or establish that jobs actually ran concurrently.
