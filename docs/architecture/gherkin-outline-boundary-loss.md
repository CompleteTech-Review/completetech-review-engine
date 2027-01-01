# Gherkin outline boundary loss

`detectGherkinOutlineBoundaryLoss` compares caller supplied integer boundary cases
across stable Scenario Outline and Examples block correspondences. A case names
an authorized requirement, outline identity, placeholder and safe integer value.
The helper uses `analyzeGherkinExampleBindings` on each snapshot, resolves the
placeholder by header name, and considers only well formed rows carrying the
requirement through the existing trace correlation rules.

Cells are checked as signed integer text using `BigInt`; no floating point
conversion or cell text is emitted. Repeated rows in a block count as one
witness. A loss is reported only when at least one eligible prior block contains
the value and no corresponding head block does. This allows a boundary witness
to move between Examples blocks while preserving outline and requirement scope.

Incomplete inventory, correspondence, ambiguous authorization, or unusable
bindings yield uncertainty and no loss claim. Results are always
`model_inferred` specification trace coverage and never claim test execution.
Callers remain responsible for parsing Gherkin, authenticating authorized
targets, selecting meaningful boundary cases and establishing correspondences.

The local fixture labels seeded and clean examples independently by requirement
and outline. Its local precision and recall are regression measurements for this
corpus only; external evaluation floors remain open pending the owner supplied
corpus and quality target.
