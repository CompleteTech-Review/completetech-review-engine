# ARIA active descendant hidden target

`evaluateAriaActivedescendantHiddenTarget` compares two caller-supplied complete
snapshots. Each observation includes an explicit document scope, caller-resolved
owner and target identities, effective accessibility-tree visibility, rule
identity, reference source location, and optionally the source location of a
hiding ancestor. References are joined by document, owner, and target, so the
same target id in separate documents remains independent.

A finding requires the same resolved reference to have been visible in the
earlier snapshot and hidden in the later snapshot. An already hidden target, an
owner that now references a different target, or a dynamic visibility state
does not establish the transition. A changed reference line or changed hiding
ancestor line can source the finding. Transitions whose possible source lines
are outside the supplied diff are counted as unchanged. Unresolved owner or
target identities and dynamic visibility contribute to a separate uncertainty
count.

Provenance, every rule identity, and every source location are validated through
`mapAriaRuleEvidence`. The caller must supply versioned rule mappings; missing
matches remain explicitly unmapped with empty WCAG criteria. Diagnostics are
deterministic and capped at Tier 0 `static_tool` evidence.

This offline helper consumes caller-resolved observations only. It does not
resolve ARIA references, inspect a DOM, infer CSS or effective visibility, or
run a browser or accessibility checker. The caller must establish both complete
snapshots, document and element identity, effective visibility, execution
provenance, mapping authority, and association with the reviewed diff. The
fixture test measures local seeded and clean precision and recall; external
evaluation floors remain open.
