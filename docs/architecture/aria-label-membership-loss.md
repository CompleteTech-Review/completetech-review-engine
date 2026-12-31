# Static ARIA `aria-labelledby` membership loss detection

`detectAriaLabelMembershipLoss` is an internal, bounded offline helper in
`@ctr/evidence`. It extends static `aria-labelledby` comparison beyond pure
reordering by identifying previously unique resolved IDREF targets that were
removed from a retained host list while at least one other resolved target
survives.

## Reuse and input assumptions

The helper reuses the document, tree scope, and stable host identity pattern
from `aria-label-order-change.ts`, and delegates document validation, bounds
checking, document and tree-scope isolation, ASCII-whitespace tokenization, and
case-sensitive ID resolution to `inspectAriaRelationshipTargets` from
`aria-relationship-targets.ts`. It does not parse source files, execute a
browser, infer attributes, or access a live page.

Callers supply two revisions (`before` and `after`) whose `documents` satisfy
`inspectAriaRelationshipTargets` bounds and validation rules (at most 200
documents, 20,000 nodes, 20,000 relationship tokens, and 1,000,000 aggregate
characters per revision), with a valid `sourceId` (non-empty string up to 512
characters without ASCII control characters) on every `ariaLabelledby` host.
Missing or malformed `sourceId` values on `ariaLabelledby` hosts are rejected
with `invalid normalized input`.

Only `aria-labelledby` tokens are compared; `aria-describedby` tokens are
ignored when aligning results from `inspectAriaRelationshipTargets`.

## Classification

Each `sourceId` present in only one revision (and unambiguous within both) is
returned in `unpairedSources`. Each paired or ambiguous `sourceId` is emitted
once in `results`:

- **Uncertain (`uncertain`, `impact: 'none'`)** when:
  - multiple hosts or nodes in a revision share the same `sourceId`
    (`ambiguous_host_pairing`),
  - the host changed document or tree scope (`scope_changed`),
  - either document inventory is incomplete (`incomplete_inventory`),
  - either document has dynamic content (`dynamic_content`),
  - any referenced token resolves to multiple definitions in the same document
    and tree scope (`duplicate_target`),
  - any referenced token is `missing` or `unknown` (`unresolved_target`), or
  - either token sequence repeats an IDREF token (`repeated_token`).
- **Membership lost (`membership_lost`, `impact: 'potential_naming_change'`)**
  when all tokens resolve uniquely without repetition, at least one previously
  resolved target is removed, and at least one other previously resolved target
  survives. Each lost target is reported with its ID and prior target node
  location once per host in `lostTargets`, alongside `survivingTargets` and
  `addedTargets`.
- **No surviving target (`no_surviving_target`, `impact: 'none'`)** when all
  previously resolved targets are removed or replaced and none survive.
- **Added only (`added_only`, `impact: 'none'`)** when all prior targets
  survive and one or more new unique resolved targets are added.
- **Reordered (`reordered`, `impact: 'none'`)** when the exact same unique
  resolved targets remain in a different order.
- **Unchanged (`unchanged`, `impact: 'none'`)** when the exact same unique
  resolved token sequence remains, ignoring ASCII-whitespace-only edits and
  shifted line or column numbers.

## Evidence limits

Results are `static_tool` evidence at most. A `membership_lost` result reports
only that a static IDREF target was removed from a retained list while another
survived. It makes no claim about computed accessible names, WCAG violations, or
browser behavior. The helper stays internal to `@ctr/evidence` and is not
re-exported from the package entrypoint. Callers remain responsible for snapshot
provenance, completeness flags, and binding results to the reviewed revisions.
