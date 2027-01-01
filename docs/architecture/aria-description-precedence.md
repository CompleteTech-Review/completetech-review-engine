# Static ARIA description precedence cue

`evaluateAriaDescriptionPrecedence` is a bounded internal helper in
`@ctr/evidence`. It compares paired caller-normalized `before` and `after`
document snapshots to detect changes where an existing explicit
`aria-description` is retained while a newly resolvable `aria-describedby`
reference is introduced on the same element.

## Scope and matching rules

- Elements are paired by `(document.id, treeScope, elementId)`. Duplicate
  document IDs or duplicate element identities within the same document and tree
  scope are rejected as invalid input.
- `aria-describedby` tokens follow the same rules as
  `aria-relationship-targets`: split on ASCII whitespace, reject non-whitespace
  control characters, and resolve IDs with exact case-sensitive matching inside
  the same document and tree scope only.
- The helper requires caller evidence that the original `aria-description` is
  nonempty (`ariaDescription.nonempty`) and that the resolved replacement text
  is nonempty and different (`ariaDescribedbyComparison: 'different'`). Raw
  description text is never accepted into or retained in emitted outputs.
- Diagnostics are emitted only for `after` locations on changed lines, mapped
  through `mapAriaRuleEvidence` with the caller-supplied reviewed mapping
  snapshot. This helper defines no new WCAG mappings.

## Classifications

- `shadowed`: explicit nonempty `aria-description` was retained, a newly
  resolvable `aria-describedby` reference covers all tokens, caller evidence
  confirms the replacement is nonempty and different, and the `after` location
  is on a changed line. Produces a mapped `static_tool` diagnostic for
  `aria/description-precedence`.
- `removed`: the original explicit `aria-description` is absent in `after`.
  Distinguished from precedence changes and emits no diagnostic.
- `equivalent` or `empty`: replacement text is equivalent to the original or
  either description is empty. Emits no diagnostic.
- `unchanged`: the element was already shadowed before the change, or the valid
  reference was added outside the changed lines. Emits no diagnostic.
- `uncertain`: references are missing, duplicate, or partially resolved across
  multiple tokens; a document is incomplete or dynamic; description evidence is
  dynamic; or comparison evidence is missing/`unknown`. Emits no diagnostic.

## Bounds and limits

Inputs are limited to 200 documents, 20,000 nodes, 20,000 relationship tokens,
and 1,000,000 aggregate characters per evaluation.

Results are a `static_tool` review cue at most (Tier 0). They establish only
what the caller-normalized snapshots report about attribute presence and ID
reference resolution. They do not execute a DOM or browser, do not evaluate
runtime rendering, do not establish WCAG conformance, and cannot establish the
output of assistive technology.
