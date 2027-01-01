# Gherkin Examples block trace loss

`detectGherkinExampleBlockTraceLoss` compares usable requirement-bound rows separately for each caller-identified Examples block. Outline and block keys are stable identities; source ordering and line positions do not define a match. A finding includes the requirement key and usable row counts before and after, so a usable row in a sibling block does not hide a loss in the affected block.

The module delegates row validation, placeholder binding, inherited and block-specific reference expansion, and authorized target correlation to `analyzeGherkinExampleBindings` and its requirement trace helper. A malformed row is excluded from the usable count. Ambiguous block identities or binding coordinates, unmatched references, or incomplete target inventories make the comparison inconclusive. Results remain capped at `model_inferred` and do not claim scenario execution.

Inputs are caller-parsed synthetic or normalized data. The caller supplies stable keys, authenticates and authorizes target inventory, and truthfully marks completeness. The helper does not parse feature files, fetch targets, execute tools, or participate in runtime wiring.
