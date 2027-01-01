# Helm CronJob name budget check

`compareHelmCronJobNameBudget` is an internal, offline helper that checks two
normalized rendered Helm inventories (`before` and `after`) for `batch/v1`
`CronJob` names exceeding the Kubernetes 52-character controller limit
(`HELM_CRONJOB_NAME_LIMIT = 52`).

## Scope and behavior

- **Normalized inventory reuse:** Both sides are projected through
  `projectHelmRenderInventory`, preserving chart metadata (`name`, `version`,
  `renderRevision`), template source references (`templatePath`,
  `documentIndex`), resource identity (`apiVersion`, `kind`, `name`) and
  namespace.
- **Controller-specific budget:** The 52-character limit is enforced separately
  from general object name validation (DNS subdomain / identifier rules).
  General kubeconform diagnostics are returned unchanged under
  `validationDiagnostics` and never suppress controller name-budget findings.
- **Supported versions:** Only `batch/v1` `CronJob` documents produce
  `static_tool` budget findings. `CronJob` documents with other `apiVersion`
  values (for example `batch/v1beta1`) emit an `unsupported-cronjob-version`
  diagnostic and no budget finding. Same-name objects of other kinds (`Job`,
  `Deployment`, `ConfigMap`, etc.) are ignored.
- **Namespace separation:** Resource identities are keyed by
  `(namespace, name)` with an omitted namespace kept distinct from named
  namespaces.
- **New vs. pre-existing findings:**
  - Newly added `CronJob` resources with `name.length > 52` are reported in
    `findings` with `reason: 'cronjob-added'`.
  - Unchanged `CronJob` resources already over 52 characters in `before` are
    reported in `preExisting` with `reason: 'unchanged-over-limit'`.
  - Caller-identified `renames` (`{ from, to }`) pair a unique `before`
    CronJob with a unique `after` CronJob: valid-to-invalid emits a `findings`
    entry with `reason: 'renamed-over-limit'`, invalid-to-invalid emits a
    `preExisting` entry with `reason: 'renamed-still-over-limit'`, and
    invalid-to-valid emits neither.
- **Deterministic output:** `findings`, `preExisting`, `duplicates` and
  `diagnostics` are sorted deterministically.

## Bounds and inconclusive cases

- At most `10_000` templates, documents (enforced by
  `projectHelmRenderInventory`) and rename entries (`HELM_CRONJOB_NAME_BUDGET_LIMIT`)
  are accepted.
- Self-renames, duplicate `from` or `to` identities, invalid identifiers and
  mismatched chart names between `before` and `after` throw
  `invalid normalized input`.
- Missing, `incomplete` or `failed` render evidence on either side returns
  `status: 'inconclusive'` with `render-unavailable` diagnostics and no budget
  findings.
- Duplicate `batch/v1` `CronJob` identities within a render are reported in
  `duplicates` and excluded from findings. Unmatched or ambiguous rename pairs
  emit `unresolved-rename` diagnostics.

## Evidence limits

- Evidence is capped at `static_tool`.
- No cluster access, Helm template execution, kubeconform execution or new
  dependencies are used.
- This check validates only the static 52-character `CronJob` name budget on
  caller-supplied normalized inventories. It does not prove runtime scheduling
  success or admission by a target Kubernetes cluster.
