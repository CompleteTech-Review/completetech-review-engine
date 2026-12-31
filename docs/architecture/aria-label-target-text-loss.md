# ARIA labelledby target text loss

`compareAriaLabelTargetTextLoss` compares two bounded, caller-normalized
snapshots. It calls `inspectAriaRelationshipTargets` for both snapshots and
requires an owner to remain at the same document, tree scope and source location
with an unchanged `aria-labelledby` reference list. Target identity is the ID
within the same document and tree scope, so a uniquely resolved target may move
between snapshots while its locations are retained in the result.

The caller supplies one `nonempty`, `empty` or `unknown` text-alternative
observation for each target. A finding requires at least one confirmed nonempty
contributor before and all confirmed empty contributors after. A surviving
nonempty contributor, empty-to-empty observations, unknown text, incomplete or
dynamic documents, missing or duplicate references, and unavailable target
observations cannot establish this transition. They are either left without a
finding or returned as an uncertainty.

Findings include owner and target locations and Tier 0 `static_tool` evidence.
No raw text is accepted or returned. The comparison does not compute accessible
names, run a browser, establish runtime behavior, or add WCAG mappings. Its
conclusions are limited to the caller's supplied static observations and the
bounded relationship inventory.
