# SpecTrace Gherkin argument placeholders

`analyzeGherkinTablePlaceholders` extends offline Scenario Outline binding analysis to
caller-parsed data table and doc string arguments. Each step carries the usual
explicit placeholder list for step text and may carry argument locations with their
own explicit placeholder lists. Omitted `arguments` means the caller's argument
inventory is unknown; `arguments: []` means the caller established that the step has
no argument. The helper does not scan text or infer names from angle brackets.

Argument placeholders bind against each `Examples` block independently. A missing
binding diagnostic identifies the scenario row and argument kind, source line, and
optional table row and column. Repeated placeholder names are deduplicated at a
single argument location while preserving diagnostics for distinct locations. The
existing example binding analyzer supplies row shape checks, inherited outline and
block references, requirement coverage, and requirement trace correlation. Evidence
remains `model_inferred`; diagnostics and results contain locations and identifiers,
not example cell or doc string contents.

Traversal is capped at 10,000 supplied outlines, steps, argument locations,
placeholders, blocks, rows, cells, references and expanded references by the
underlying analyzer. The helper consumes structured locations only and adds no
Gherkin parser. Callers parse arguments, decide which angle-bracket names are real
placeholders, authorize requirement targets, bind all inputs to one repository
snapshot, and establish whether their target inventory is complete. Unknown
argument inventories are reported per affected example row. No output implies that
a scenario ran or passed.
