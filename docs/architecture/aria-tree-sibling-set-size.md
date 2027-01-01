# ARIA tree sibling set-size conflicts

`detectAriaTreeSiblingSetSizeConflicts` checks a bounded list of caller-normalized
treeitem observations for incompatible positive `aria-setsize` declarations within
one resolved sibling group. Groups are keyed by document identity, tree identity,
and resolved parent identity, including a distinct root parent that cannot collide
with an item whose identifier is `root`.

A partial or virtualized rendered collection can legitimately contain fewer nodes
than its declared `aria-setsize`. This helper compares explicit positive sizes to
each other without deriving total set size from visible row counts. Repeated
observations of the same item with the same declared size collapse to the
lexicographically earliest source location; contradictory positive sizes for the
same item in one sibling group are rejected as invalid normalized input.

Unknown sizes (`-1` or `null`), dynamic values (`dynamic: true`), missing tree
identities (`treeId: null`), and unresolved parent ownership
(`{ kind: 'unresolved' }`) are treated as uncertain and counted once per distinct
observation key instead of participating in conflict comparisons.

An incomplete group (`complete: false`) does not suppress a conflict already
witnessed among explicit positive declarations in that group; `incompleteGroups`
counts each affected resolved group once. Diagnostics are emitted only for
conflict witnesses located on changed lines using `indexChangedLines` and
`matchChange`; conflict witnesses outside changed lines increment `unchanged`.
Each diagnostic carries the full sorted witness list for the group and reuses
`mapAriaRuleEvidence` for exact tool, version, rule, and WCAG mapping without
defining new WCAG policy. Unmapped rules remain explicitly `unmapped` with empty
`wcag` criteria.

Inputs are limited to 1,000 item observations. Identifiers are bounded to 128
characters, paths to 512 repository-relative characters, and line/column
coordinates to safe positive integers. Sparse arrays and malformed inputs throw
`invalid normalized input`. This is an internal static-evidence-only helper: it
performs no DOM traversal, does not resolve tree ownership, executes no tool, and
adds no package export or external integration.

## Evaluation corpus

`fixtures/evaluation/aria-tree-sibling-set-size-v1/corpus.json` provides seeded
and clean synthetic cases with independent labels keyed by document, tree, parent,
and affected element. The unit test scores local exact precision and recall and
tracks uncertainty separately. External evaluation floors and regression gates
remain open for the repository owner.
