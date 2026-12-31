# Static ARIA combobox active option ownership

`inspectAriaComboboxActivePopup` compares an expanded combobox's controlled
listbox with the listbox that owns its active option. For example, if a city
combobox controls `cities` but names an option owned by `countries`, the
result identifies both listboxes, the combobox and the option, with their
repository paths, lines and optional columns.

## Snapshot contract

The internal helper uses the [popup role checker](aria-combobox-popup-role.md)
for document validation, expansion, popup type and target resolution. Each node
can also supply `ariaActiveDescendant` (the extracted `aria-activedescendant`
value), `ownerId` (one resolved immediate owner) and `dynamic` (true when the
node or its relationship may change). Omitted or null ownership ends a chain.
The caller must resolve ownership before inspection, mark incomplete inventories
with `complete: false` and flag dynamic content. Source order, proximity and
raw `aria-owns` values supply no ownership evidence.

Each explicit combobox gets one result in document and node order. Comparison
requires a complete, static document, a unique combobox ID, `aria-expanded="true"`,
and a single ID each in `aria-controls` and `aria-activedescendant`. The popup
must be a listbox with implicit or explicit listbox type. The active target
must be an option. IDs are exact and case-sensitive within one document and
`treeScope`. ASCII whitespace separates references. Separate controls may
share a popup. A repeated ID in another scope has no effect.

- `match` means the option belongs to the controlled listbox directly or
  through one or more groups.
- `mismatch` requires a different, uniquely identified nearest listbox.
  Only this result emits an `aria/combobox-active-popup` observation at the
  combobox location.
- `unavailable` covers collapsed or unknown expansion, ambiguous or absent
  references, unsupported roles and incomplete or dynamic evidence. A chain
  ending before a listbox, a dangling or duplicate owner, a dynamic node or
  a cycle cannot establish a mismatch. Explicit links above either listbox
  are checked for missing, ambiguous, dynamic or cyclic ownership as well.

## Bounds and evidence

The limits are 200 documents, 20,000 nodes, 20,000 combined controls, active
and owner references, and 1,000,000 aggregate snapshot characters. The popup
checker's own limits also apply. Each relationship string is limited to
100,000 characters and each ID to 512. Iterative traversal caches shared
ownership paths. All results are retained. At most the first 1,000 mismatches
produce observations. Malformed or excessive input raises `invalid normalized input`.

Supply execution provenance and a versioned rule mapping together to obtain
[ARIA diagnostics](aria-rule-evidence.md). Without both arguments the helper
returns observations alone alongside the results. The mapper preserves the
caller's WCAG criteria and marks unknown rules as unmapped. The caller must
authenticate execution, extraction, locations, completeness and mapping and
bind them to the reviewed snapshot.

The ceiling is Tier 0 `static_tool`. This comparison cannot establish actual
keyboard focus, interaction, assistive technology output or WCAG conformance.
It runs no browser, parser or sandbox and changes no package exports,
manifests or UI.
