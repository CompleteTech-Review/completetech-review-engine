# Comparison identity parity

The fictional comparison preview and its offline Markdown export share one
alignment function. It validates each assessment's finding identities, groups
findings by the supplied identity, sorts identities and duplicate findings
deterministically, and classifies each group once for both renderers.

An identity repeated within either assessment is ambiguous. Every occurrence is
retained in its assessment column and the group is not used to infer overlap or
disagreement. A unique identity present once in both assessments is an overlap;
different model votes add a disagreement marker. A missing result is rendered
according to assessment status, so a running assessment's missing finding remains
incomplete rather than absent. Policy decisions remain separate from model votes.

The display retains fictional verifier links. Markdown sanitizes visible values
and reports evidence presence without exporting evidence labels or destinations.
Assessment positions, rather than display names, identify the two columns, so
equal names do not merge reviewer data. The focused parity, Markdown and preview
tests cover duplicates, equal names, shuffled input, abstentions, missing evidence
and incomplete assessments.
