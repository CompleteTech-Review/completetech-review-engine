# Static ARIA combobox selection retention comparison

`compareAriaComboboxSelectionRetention` is a bounded internal helper in
`@ctr/evidence`. It compares caller-normalized `before` and `after` snapshots
for retained single-select comboboxes where the active option survives a popup
rerender but loses its explicit selected state or retains a stale previous
selection. It reuses document-scope, location, and bound conventions from
`aria-relationship-targets` and delegates WCAG mapping to `mapAriaRuleEvidence`
when caller-supplied execution provenance and mappings are provided.

## Input assumptions

- `before` and `after` each contain normalized documents with a unique `id`,
  `complete` and `dynamicContent` flags, and nodes carrying repository-relative
  source locations, `treeScope`, optional `id`, `role`, `ariaControls`,
  `ariaActiveDescendant`, `ariaSelected`, `ariaMultiSelectable`,
  `ownerListboxId`, `selectionContract`, and `selectionMode`.
- The caller is responsible for authenticating snapshot extraction, source
  location provenance, completeness flags, ownership attribution, and binding
  to the reviewed commit.
- When `provenance` and `mappings` are passed, both must be provided together.

## Semantics

Each combobox is keyed by `(document, treeScope, controlId)`. Repeated IDs in
different `treeScope`s or documents remain isolated. Duplicate document IDs or
duplicate combobox IDs inside the same `(document, treeScope)` are rejected as
ambiguous identities.

A comparison emits a `newly_divergent` observation only when all of the
following hold:

1. Both `before` and `after` declare `selectionContract: 'selection_follows_focus'`
   on the combobox. Controls without that contract (including editable
   comboboxes with omitted, `manual`, or `unknown` contracts) are skipped with
   `missing_focus_contract`.
2. Both snapshots are `complete: true` and `dynamicContent: false`. Otherwise
   the result is `unavailable` with `incomplete_or_dynamic`.
3. `ariaControls` resolves uniquely within the same `(document, treeScope)` to
   a single `role="listbox"` node with the same `id` in both snapshots, and
   neither the combobox nor the listbox is declared multi-select.
4. `ariaActiveDescendant` resolves uniquely to an owned `role="option"` whose
   `ownerListboxId` matches the resolved listbox, all owned options have unique
   IDs and non-`unknown` `ariaSelected` values, and at most one owned option is
   `aria-selected="true"`.
5. The active option ID in `after` existed in the listbox's owned options in
   `before` (stable option identity across the rerender).
6. In `after`, `ariaActiveDescendant` differs from the selected option:
   - `lost_selection` when no owned option has `aria-selected="true"`.
   - `stale_selection` when a different owned option still has
     `aria-selected="true"`.
7. The divergence is new relative to `before` (either `before` was synchronized,
   or the divergent `(activeId, selectedId)` pair changed).

Unchanged prior divergences return `existing_divergence`, cleared divergences
return `resolved`, and synchronized switches return `synchronized`; none of
these emit observations. Ambiguous targets, duplicate option IDs, or options
owned by a different listbox return `unavailable` with `ambiguous_ownership`.

Results are sorted deterministically by `(document, treeScope, controlId,
path, line, column)`. Observations are sorted deterministically by `(path,
line, column, rule)`.

## Limits

- Aggregate inputs across both snapshots are bounded to 200 documents per
  snapshot, 20,000 nodes total, 2,000 comboboxes per snapshot, and 1,000,000
  aggregate characters.
- Emitted observations are capped at 1,000 to match `mapAriaRuleEvidence`;
  `observationsTruncated` reports when additional observations were omitted.
- Invalid shapes, sparse arrays, non-relative paths, invalid state enums,
  ambiguous document/control identities, or mismatched `provenance`/`mappings`
  presence throw `invalid normalized input` without echoing input values.
- Evidence is capped at Tier 0 `static_tool`. The helper performs no browser
  interaction, DOM execution, focus policy invention, or WCAG certification,
  and makes no runtime claims. This helper remains internal and does not alter
  package exports, manifests, UI, or CI.
