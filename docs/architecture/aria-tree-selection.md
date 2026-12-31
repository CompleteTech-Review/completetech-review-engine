# Offline ARIA tree selection evidence

`evaluateAriaTreeSelection` checks caller-normalized nodes with explicit `tree`,
`treeitem` and `group` roles and explicit ownership edges. It does not infer
roles, execute a DOM, or inspect source. The caller supplies the rule and WCAG
mapping versions; both are returned unchanged. Evidence is capped at
`static_tool`.

A tree must explicitly declare `selectionMode: 'single'` or `'multiple'`. A
single-select tree is checked across all owned treeitems, including items in
nested groups. A nested explicit tree starts an independent selection scope.
Trees named in `multiSelectTreeIds` permit multiple selected treeitems. The
selected state must be explicitly observed as true or false; keyboard focus is
not used as selection.

Duplicate owners, ownership cycles, dangling or incomplete ownership
observations, missing selection mode or selected state observations, and dynamic
subtrees produce incomplete results.
Ambiguous or incomplete trees do not receive a multiple-selection conclusion.
Findings retain affected source locations in deterministic order. Inputs and
diagnostics are bounded to 1,000 entries, and source paths and identities are
validated before evaluation.

This module is internal and performs no sandbox integration. The caller must
verify that normalized roles, ownership, state observations and mapping versions
are authentic and complete. Static evidence does not establish browser behavior,
keyboard interaction, conformance, or that a pinned tool ran.
