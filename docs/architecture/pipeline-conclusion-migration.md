# Pipeline conclusion migration evidence

`projectPipelineConclusionMigration` accepts bounded run history for one repository
on two supplied heads and an expected workflow inventory. It uses
`projectPipelineRunHistory` to validate scope, normalize duplicate records, and
select the highest recorded attempt within each distinct run. For each workflow,
the result lists exact conclusion counts on both sides and their per-category
difference; run IDs are retained with their effective attempt but are never paired
across heads.

Only completed runs contribute to conclusion counts. Pending run counts and each
history status (`missing`, `incomplete`, `pending`, or `completed`) remain separate.
An incomplete history can still show counts for completed runs that were observed,
but those counts do not establish that the supplied history is exhaustive. Inputs
are offline and bounded by the shared history projector (500 records and 64
workflows). The evidence ceiling is `static_tool`: this projection does not fetch
GitHub data, run workflows, inspect logs, or establish a reproduced test result.
