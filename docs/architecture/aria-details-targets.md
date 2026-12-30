# ARIA details target inspection

`inspectAriaRelationshipTargets` checks caller-normalized `aria-details` ID
references alongside the existing `aria-labelledby` and `aria-describedby`
checks. It splits ID reference lists on ASCII whitespace and emits one result for
each distinct token on a source node and attribute. A target resolves only when
exactly one element with that ID exists in the same document and normalized tree
scope. A unique reference to the source element itself is `self-referential`;
multiple matching elements are `duplicate`. On a complete, non-dynamic snapshot,
zero matches are `missing`; otherwise they remain `unknown`.

Results retain the source document, tree scope, attribute, token and source
location. Findings for missing, duplicate and self-referential references are
advisory observations under `aria/details-target`. They report static facts about
the supplied snapshot only. They do not map to WCAG criteria or establish
assistive technology behavior, accessibility conformance, or runtime behavior.

The caller must provide trustworthy normalized IDs, locations, document
boundaries, and stable tree-scope identities. This module does not parse source,
inspect a browser, follow references across documents, or access external data.
Different shadow trees must have different `treeScope` values. Dynamic or
incomplete inventories cannot prove that a missing target is absent; known
matches are still reported, while no-match references stay unknown. Renaming a
details panel requires the reference token and the panel ID to agree in the
normalized snapshot.

The existing input bounds apply, including document, node, token and character
limits. Invalid normalized input rejects the whole inspection. Output is sorted
by document and source location so equivalent inventories in different input
orders produce the same results.
