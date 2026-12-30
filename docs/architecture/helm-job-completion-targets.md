# Offline Helm Job completion target checks

`checkHelmJobCompletionTargets` is an internal helper in `@ctr/evidence` that
inspects caller-normalized Kubernetes `batch/v1` `Job` manifests for ordinary
fixed-count completion targets that cannot progress under their declared static
configuration.

## Input contract

The helper accepts a bounded inventory with a render completeness state
(`complete`, `incomplete`, or `failed`) and a list of rendered template entries:

- `path`: repository-relative template path (`<= 512` characters, no traversal
  segments).
- `documents`: normalized `batch/v1` `Job` records containing:
  - `documentIndex`: non-negative safe integer
  - `apiVersion`: `'batch/v1'`
  - `kind`: `'Job'`
  - `name`: restricted identifier (`<= 256` characters)
  - `namespace` (optional): restricted identifier (`<= 256` characters)
  - `completionMode` (optional): restricted identifier; omitted defaults to
    `NonIndexed`
  - `completions` (optional): non-negative safe integer representing the
    declared effective completion count
  - `parallelism` (optional): non-negative safe integer representing the
    declared effective parallelism count
  - `suspend` (optional): explicit boolean suspension state

## Limits and rejection

- `maxTemplates`: 10,000 templates per inventory
- `maxDocuments`: 10,000 Job documents across all templates

Malformed entries, non-`batch/v1` or non-`Job` records, negative or non-integer
counts, non-boolean `suspend` values, duplicate `(templatePath, documentIndex)`
locations, duplicate `(namespace, name)` Job identities, and inventories
exceeding the bounds throw `invalid normalized input`.

## Classification

When `completeness` is `incomplete` or `failed`, the helper returns
`status: 'inconclusive'`, empty result lists, and a single `render-unavailable`
diagnostic.

For `complete` inventories, each Job is attributed to its rendered `namespace`
(when declared), `job` name, `templatePath`, and `documentIndex`, and classified
deterministically:

- `uncertain` (`unsupported-completion-mode`): `completionMode` is present and
  not `NonIndexed` (for example, `Indexed`).
- `uncertain` (`missing-effective-count`): `completions` or `parallelism` is
  omitted.
- `no-target` (`zero-completion-target`): `completions` is `0` (no remaining
  work).
- `suspended` (`explicitly-suspended`): `suspend` is `true` with remaining work
  (separated from zero worker findings).
- `active` (`positive-parallelism`): `parallelism > 0` and not explicitly
  suspended.
- `stalled` (`zero-parallelism`): `completions > 0`, `parallelism === 0`, and
  `suspend === false` (reported in `findings`).
- `uncertain` (`missing-suspend-state`): `completions > 0`, `parallelism === 0`,
  and `suspend` is omitted.

All output arrays (`observations`, `findings`, `suspended`, `uncertain`) are
sorted deterministically by `(namespace, job, templatePath, documentIndex)`.

## Evidence ceiling and limits

Every observation, diagnostic, and the top-level `evidenceCeiling` are capped at
`static_tool`. This helper checks static normalized configuration only: it does
not parse raw YAML, render Helm charts, schedule workloads, inspect cluster
status (such as completed pod counts), or assert deployment failure.
