# Gherkin Scenario Outline tag intersection loss

`detectGherkinOutlineTagIntersectionLoss` compares caller-parsed snapshots using
stable caller-supplied outline, block, and row IDs. Effective row tags are the
union of feature, Rule, Scenario Outline, and enclosing `Examples` block tags.
Rows are matched by stable ID, so source line changes and row reordering do not
change correspondence. The caller supplies explicit groups of at least two
required tags for normalized requirement references.

A loss is emitted only when a retained row had every tag in a group before,
does not have the full conjunction afterward, the requirement reference remains
on that row, the reference resolves uniquely through
`correlateRequirementTraceLinks`, and every individual required tag remains in
the same outline's effective tag inventory. This captures redistribution across
`Examples` blocks while avoiding reports for a wholly removed tag. Requirement
correlation retains the `model_inferred` evidence level. An incomplete parsed
snapshot produces an inconclusive result; an incomplete link inventory leaves
references unresolved or unknown.

These are limited conjunction semantics. The helper does not parse Gherkin,
evaluate tag expressions, infer caller groups, authenticate links, establish
snapshot correspondence, or claim that any scenario executed. Callers must
normalize tags and references, authorize linked targets, bind inputs to the
intended revisions, and provide honest completeness flags.
