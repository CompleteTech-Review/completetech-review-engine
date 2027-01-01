# dbt source column classification

`compareDbtSourceColumnClassification` compares caller-normalized source column
labels across two inventories. It joins sources by package-qualified dbt
`unique_id` and columns by exact column name. The caller supplies effective
labels after resolving dbt configuration, including whether each label was
explicit or inherited. A change from inherited to explicit with the same label
is equivalent and is not reported as a loss.

Only retained sources and retained columns can produce label losses. Removed
sources and missing columns are diagnostics. Both source inventories must be
complete to compare. If inheritance resolution is unavailable for either side
of a source, that source's column comparisons remain unknown. Labels and
lineage use bounded caller-provided normalized records.

The caller also supplies direct source-column-to-model-column lineage for each
side, with explicit completeness flags, and independently extracted model-column
labels. A loss lists the union of known direct consumers when both lineage
inventories are complete. The downstream status says whether that model column
kept the label independently, lost it, or is unknown; downstream classification
does not cancel or rewrite the source metadata loss. Incomplete lineage leaves
consumer attribution empty and emits an unknown diagnostic.

Results are `model_inferred` configuration observations. This helper does not
parse dbt files or SQL, run dbt, inspect SQL or data values, establish runtime
data handling, resolve configuration itself, or claim that a test or query ran.
Outputs contain normalized identities and label identifiers only.
