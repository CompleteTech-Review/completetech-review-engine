# ARIA dialog description scope comparison

`compareAriaDialogDescriptionScope` compares two bounded, caller-normalized
snapshots. Each snapshot follows the `inspectAriaRelationshipTargets` inventory
contract and adds explicit `role`, `ariaModal`, `parentId`, and `inert` facts.
IDs and parent links resolve only within the same document and tree scope. The
caller supplies a complete, non-dynamic before and after inventory, locations,
and normalized containment facts; this helper does not parse markup or infer
ancestry.

For a retained explicit modal dialog (`role: "dialog"`, `ariaModal: true`) with
an unchanged `aria-describedby` value, the comparison resolves each distinct
target ID through the shared relationship inventory. Repeated tokens are
deduplicated while preserving their first occurrence. It reports a target when
it was a descendant of the dialog before and is outside the dialog under an
explicitly inert ancestor after. Findings include the dialog and target IDs,
the target's new location, the former containment path from dialog to target,
and Tier 0 `static_tool` evidence. Mixed references are evaluated individually,
so an outside target does not hide a moved in-dialog target.

Missing or duplicate references and incomplete ancestry do not produce a
finding. Unresolvable parent links, parent cycles, or ambiguous parent IDs are
reported as ancestry uncertainty. The signal is advisory: it identifies a
description source placed under explicitly inert content, but does not claim
that computed accessible text is empty, determine the full accessible name or
description, simulate assistive technology, or establish browser behavior,
execution provenance, or WCAG conformance. The caller remains responsible for
authenticating extraction, completeness, locations, and revision binding.
