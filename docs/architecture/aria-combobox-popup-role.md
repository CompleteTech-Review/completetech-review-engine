# Static ARIA combobox popup role evidence

`inspectAriaComboboxPopupRoles` is a bounded internal helper in `@ctr/evidence`.
It builds on the document-scope, location, and bound conventions in
`aria-relationship-targets` and delegates WCAG mapping to `mapAriaRuleEvidence`
when caller-supplied execution provenance and mappings are provided. The helper
does not parse source, execute a browser, run a DOM, or invent WCAG policy.

## Input assumptions

The caller supplies already normalized document snapshots with a unique document
ID, `complete` and `dynamicContent` flags, and nodes containing repository-relative
source locations, `treeScope` identities, optional `id`, `role`, `ariaControls`,
`ariaExpanded`, and `ariaHaspopup` strings.

The caller is responsible for authenticating the snapshot, extraction, source
location provenance, completeness flags, and binding to the reviewed commit.
When `provenance` and `mappings` are passed, both must be provided together;
the caller remains responsible for authenticating execution and ensuring the
mapping is authoritative and accurate.

## Semantics

Only nodes with normalized `role="combobox"` and an explicit `aria-controls`
attribute are evaluated. Each nonempty ASCII-whitespace-separated IDREF token is
resolved strictly within the same document and `treeScope` using exact,
case-sensitive ID matching. Multiple combobox controls may reference the same
popup ID without conflict.

- **Implicit vs explicit popup type**: omitted `aria-haspopup` implies
  `listbox` (`popupSource: 'implicit'`). Explicit `listbox`, `menu`, `tree`,
  `grid`, and `dialog` map to those roles (`popupSource: 'explicit'`). Explicit
  `true` maps to `menu` (`popupSource: 'explicit'`). Explicit `false` disables
  popup expectation (`popup-disabled`). Any other value is marked
  `unrecognized`.
- **Agreement vs unavailable observations**: only a uniquely resolved target
  with both a known expected popup role and a single normalized target role
  produces `match` or `mismatch`. Ambiguous targets (`ambiguous-target`),
  collapsed controls with an absent popup (`collapsed-popup-absent`), incomplete
  or dynamic documents (`incomplete-document`), complete documents with an
  absent target (`target-absent`), disabled or unrecognized `aria-haspopup`, and
  missing/non-single target roles (`unknown-target-role`) are returned as
  `unavailable` and never emit mismatch observations.
- **Observations and static evidence**: only `mismatch` results emit
  `aria/combobox-popup-role` observations preserving source coordinates. When
  provenance and mappings are supplied, `mapAriaRuleEvidence` returns Tier 0
  `static_tool` diagnostics preserving caller-provided WCAG mappings. Without
  provenance and mappings, `diagnostics` is empty.

## Limits

Inputs are limited to 200 documents, 20,000 nodes, 20,000 `aria-controls`
tokens, and 1,000,000 aggregate input characters. Emitted mismatch observations
are capped at 1,000, matching the evidence mapper's input limit; all evaluated
results are still returned. Document and tree-scope IDs
and source paths must be valid normalized labels and repository-relative paths.
Invalid input throws a fixed error (`invalid normalized input`) without echoing
input values.

Results are `static_tool` evidence at most. They establish only what the
normalized snapshot says about explicit combobox popup references and role
agreement. They do not verify runtime DOM mutation, focus management, keyboard
interaction, screen-reader announcement, or WCAG conformance. Unknown or
unavailable observations are not findings and do not imply that a popup exists
or conforms. This helper remains internal and does not alter package exports,
manifests, UI, or CI.
