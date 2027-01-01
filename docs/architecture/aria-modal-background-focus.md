# ARIA modal background focus

`evaluateAriaModalBackgroundFocus` is an internal, offline helper that checks
whether caller-established sequentially focusable controls remain outside an
active modal dialog in a normalized single-document element inventory.

## Supported subset

Each input supplies:

- A `documentId` and a bounded list (up to 1,000 items) of elements with stable
  identities, explicit `parentId` links (`null` for roots), repository-relative
  source locations, optional `role`/`ariaModal`/`active` flags, and
  caller-established `focusability` (`focusable`, `not_focusable`, or
  `unknown`).
- `containmentComplete` asserting whether `parentId` containment facts are
  complete for the document.
- An optional `activeModalId` naming the explicit active modal root.
- A caller-versioned `mapping` with 1 to 10 unique WCAG criterion identifiers.

Descendant membership is resolved by walking `parentId` links, so controls
inside nested wrappers within the active modal remain contained. Setting
`ariaModal: true` alone is not treated as proof that a dialog is active or that
background focus is trapped: an inactive dialog yields `no_active_modal`, and an
active modal with `ariaModal: true` still reports any external `focusable`
controls.

## Outcomes and diagnostics

- `no_active_modal`: no explicit `activeModalId` and no element with
  `active: true`.
- `inconclusive` (`ambiguous_active_modal`): more than one active modal root is
  asserted, or `activeModalId` conflicts with another element marked
  `active: true`.
- `inconclusive` (`incomplete_containment`): `containmentComplete` is `false`.
- `incomplete` (`incomplete_focus_observations`): one or more external elements
  have `focusability: 'unknown'`; confirmed external `focusable` controls are
  still reported in `diagnostics`.
- `complete`: containment is complete and all external focus observations are
  known.

Each `external_tab_stop_while_modal_active` diagnostic carries both the active
modal location and the external control location, the caller-versioned
`mappingVersion`, the copied `wcag` criteria, and `evidenceLevel: 'static_tool'`
(`tier: 0`). Diagnostics are sorted deterministically by control location and
identity so reordered inputs produce identical output.

Malformed inputs (duplicate identities, missing parents, parent cycles, sparse
arrays, invalid paths, invalid WCAG identifiers, contradicting
`activeModalId`/`active: false`, or inputs over the 1,000-element bound) throw
`invalid normalized input`.

## Evidence ceiling and non-goals

Evidence is capped at Tier 0 `static_tool`. This helper does not inspect a live
DOM, execute sandboxed tools, simulate browser `inert`/tabindex behavior, infer
focusability, run a browser or assistive technology test, change evidence
policy, or perform live integration. Callers are responsible for authenticating
any upstream snapshot, establishing accurate containment and focusability facts,
and supplying an authoritative WCAG mapping.
