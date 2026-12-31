# Static ARIA reference target reuse evidence

`compareAriaReferenceTargetReuse` accepts two caller-normalized revisions and
separate caller-provided stable node identity maps. It calls
`inspectAriaRelationshipTargets` on each revision and compares retained
`aria-labelledby` and `aria-describedby` tokens by stable referencing-node
identity, attribute, and exact token. Token order has no bearing on the result.

A target is compared only when its token resolves to exactly one node in the
same document and tree scope in both revisions, both inventories are complete
and non-dynamic, and both target nodes have stable identities. A different
target identity produces a changed observation with referencing and target
locations from each revision. A target moving to another source line keeps its
identity and does not count as reuse. Duplicate IDs, partial identity maps,
incomplete inventories, and dynamic content produce an uncertain result. When a
reference is observed in only one revision and the other inventory is incomplete
or dynamic, its uncertain result includes only the observed referencing location.

The output contains locations and IDREF tokens only; it does not include node
text. It is a static observation of the supplied snapshots. It does not claim a
computed accessible name, determine a WCAG violation, or establish browser
behavior or accessibility conformance. Callers remain responsible for the
authenticity and completeness of snapshots and identity maps.
