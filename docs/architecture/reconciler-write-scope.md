# Reconciler write-scope guard

`scripts/reconciler_write_scope.py` is a pure, offline guard for proposed
planning reconciler write operations. It enforces the allowlist in code before
any caller performs a mutation, using:

- the approved manifest's `defaults` (`org`, `repo`, `project_title`), `items`
  and `taxonomy`,
- an explicit `TrustedProjectIdentity` (`org`, `number`, `node_id`, `title`)
  that must match the manifest defaults, and
- an observed `ctr-key` to issue binding map.

## Vocabulary and allowed writes

The guard imports `FIELD_TO_DESIRED` and `MIRROR_PREFIXES` from
`scripts/ctr_plan.py` so both share the exact same diff vocabulary:

- `labels`: requires the observed issue binding to provide an explicit
  `labels` list of non-empty strings (missing, `null` or malformed
  observations are refused because the guard cannot confirm that existing human
  labels survived; an observed empty list `[]` is accepted). May add only
  labels declared in `taxonomy.labels`, may remove only automation-owned mirror
  labels (`status:*`, `priority:*`), and keeps `add`, `remove` and `labels`
  consistent with the observed list while preserving existing non-mirror labels
  already present on the issue.
- `milestone`: may set only a non-empty milestone title declared in
  `taxonomy.milestones` (removals are refused).
- `add-to-project`: requires matching `project_id` and `project_number` (and
  `project_title` if provided) against the trusted Project identity, plus a
  matching observed `node_id` that is uniquely bound among observed issues in
  the designated repository.
- `field`: requires matching trusted Project identity and observed
  `project_item_id` that is uniquely bound among observed issues in the
  designated repository, allows only the five fields in `FIELD_TO_DESIRED`
  (`Status`, `Readiness`, `Readiness Note`, `Priority`, `Level`), forbids `null`
  values, and checks single-select values against `taxonomy.fields`.

Every operation must carry explicit `org`, `repo`, `key`, `issue` and `kind`
fields matching the manifest defaults, a declared manifest item key, and the
unambiguous observed issue binding.

## Refusals and audit records

The guard fails closed and returns a `ScopeDecision` without mutating any caller
input. Refused decisions carry `operation=None`, a bounded `reason_code`, a
control-character-sanitized bounded `reason` (at most 200 characters), and a
bounded `affected` identity dictionary (`key`, `org`, `repo`, `issue`,
`project_id`, `project_number`, `project_item_id`, `kind`, `field`).

Unknown operations, unexpected keys, unrelated fields (such as `Size`), unbound
or ambiguous issue-number and Project-target bindings, mismatched
organization/repository/Project/item targets,
unknown manifest keys, and state or acceptance writes (`state`, `close`,
`reopen`, `acceptance`, `approve`, `Claim Status`) are all refused.

`filter_proposed_operations(...)` applies the guard across a list of proposed
operations and separates defensive copies of allowed operations from the audit
records of refused operations.

## Boundaries

This module performs no network I/O, reads no credentials or environment
variables, and is separate from the live `ctr_plan.py sync` CLI. Live GitHub
App registration, owner-approval authentication, scoped mutation transport and
end-to-end audited denial in a disposable repository and Project remain open
for the reconciler owner.

## Offline test

```bash
python3 -B -m unittest scripts/tests/test_reconciler_write_scope.py
```
