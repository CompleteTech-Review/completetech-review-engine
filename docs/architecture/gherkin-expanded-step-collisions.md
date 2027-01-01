# SpecTrace expanded Gherkin step collisions

`findGherkinExpandedStepCollisions` compares caller parsed Scenario Outline
examples offline. It reuses `analyzeGherkinExampleBindings`, so only rows with
unique headers, all required placeholder bindings, and the expected number of
cells participate.

Each listed placeholder is substituted once from its header's cell. Replacement
text is inserted literally and is never scanned again. The comparison uses the
whole ordered array of expanded step strings, keeping separate step boundaries.
Rows are grouped only within the same outline and the same merged, sorted
outline plus `Examples` requirement references. Different cell tuples that
produce the same sequence form a collision. Identical full tuples are grouped
under one tuple index with all their row locations, so literal duplicate rows
alone do not form a collision. Unused column names are reported to make clear
that an otherwise irrelevant cell can distinguish two tuples.

Results contain source locations, requirement references, tuple indices, unused
column names, and a SHA-256 fingerprint of the expanded sequence. They do not
return cell values or expanded step text. Input collections and strings inherit
the existing binding analyzer's limits. Diagnostics from binding validation are
included, while invalid rows are excluded.

Every result remains `model_inferred` and sets `representsTestExecution` to
`false`. This helper compares supplied parsed structures; it does not parse
Gherkin, invoke step definitions, or claim that scenarios ran.
