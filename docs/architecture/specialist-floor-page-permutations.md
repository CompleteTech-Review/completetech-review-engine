# Specialist floor page permutations

`apps/worker/test/specialist-floor-page-permutations.test.ts` checks the additive routing invariant for `evaluateReferencedIssueSpecialistsPages` against both the baseline `evaluateRoutingFloor` result and the single-read `evaluateReferencedIssueSpecialists` helper over a bounded synthetic matrix.

## Matrix coverage

- **Trusted option catalog subsets**: all 8 subsets of a 3-entry catalog containing `house-style` (already present in the mandatory floor via policy), `doc-smith`, and `test-pilot`.
- **Association shapes**: distinct issue order, reversed order with shared referenced and closing issues, and fully shared reversed lists. Every page request must carry the exact deduplicated Project item IDs.
- **Page breaks**: `[3]`, `[1, 2]`, `[2, 1]`, and `[1, 1, 1]`.
- **Duplicate selections on distinct items**: repeated specialist option selections across distinct items deduplicate to the same sorted identities and counts.
- **Selection removal**: removing options step by step down to the empty set—including removing the option mapped to `house-style`—never removes any baseline floor agent.
- **Last-page placement**: moving the only selected item from the first page to the last page preserves exact agent identities and counts.
- **Missing or inconsistent pages**: missing items, duplicate or unrelated items across pages, incoherent `observedAt` timestamps, mismatched `projectId` or `fieldId`, trailing cursors on the final page, repeated cursors, and unknown option IDs on a later page all reject without returning a partial route.

## Scope

The test uses deterministic offline fixtures only. It does not call GitHub Projects, change routing policy, or exercise production wiring or authentication.
