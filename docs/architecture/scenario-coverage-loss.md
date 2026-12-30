# SpecTrace scenario coverage loss

`compareRequirementScenarioCoverage` correlates each revision independently with
`correlateRequirementScenarioCoverage`, then matches authorized requirement
identities by kind, identifier and source. For a requirement referenced in the
previous revision, it reports a loss only when both scenario inventories are
complete and the previous target was unambiguous. A head target absent from the
authorized inventory is `removed-from-authorized-inventory`; a retained target
with no remaining scenario reference is `last-scenario-reference-lost`. Each
loss includes the previous scenario path, line and name, and results are sorted
deterministically.

An incomplete inventory, an ambiguous target, an unreferenced previous target,
or unavailable previous coverage cannot establish that the last link was lost.
Such cases produce no loss finding. Both revision inputs must be normalized
scenario records and caller-authorized targets already bound to their respective
revisions. The helper does not fetch issues, authenticate sources, establish
requirement implementation, or claim that scenarios executed. Its evidence
ceiling is `model_inferred`, which describes only the inferred change in supplied
trace links.
