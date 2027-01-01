# SpecTrace Gherkin Examples trace reassignment

`compareGherkinExamplesTraceReassignment` compares the effective authorized
requirement links of stable Examples row identities across two caller supplied
revisions. A retained row whose values are unchanged can be attributed a loss
and gain when it moves between blocks, even if the outline still links to both
requirements through other rows.

## Supplied parse model

This is an offline comparison over normalized inputs. The caller supplies
scenario identities, block identities, row identities and values, source lines,
parse completeness, and requirement references. Each row inherits the union of
its outline's scenario references and its containing block's references. The
row itself has no reference field. Values are carried as normalized strings;
the comparator does not parse Gherkin, infer identities, or interpret values.
The caller must keep an identity stable only while it denotes the same row and
must report incomplete parsing or row inventories explicitly.

## Resolution and comparison

For each row, the module sends the combined references through
`correlateRequirementTraceLinks` with that revision's authorized target
inventory. Only uniquely resolved `(kind, identifier, source)` targets enter
the effective set. Missing or unauthorized references and ambiguous authorized
targets make that row unassessed. A missing reference is unassessed even when
the inventory claims completion because it has no authorized resolution.

Rows join by `(scenario id, row id)`. A duplicate row identity in a revision,
duplicate scenario identity, incomplete parse, incomplete requirement
inventory, or partial row inventory makes the affected row unassessed. When a
retained row has changed values, it is not reported as a reassignment; the
stable row ID alone cannot establish that the row was moved unchanged. A
reassignment contains sorted lost and gained targets and the previous and head
block IDs. Moving between blocks with the same effective target set produces no
finding. Pure row ordering changes also produce no finding.

## Bounds and evidence ceiling

The input is bounded to 1,000 scenarios, 500 blocks per scenario, 500 rows per
block, 1,000 authorized targets, 10,000 total rows and 10,000 row references.
Results are deterministically sorted and capped at 1,000 reassignments and
1,000 unassessed entries, with totals and `truncated` preserving the full
counts. Findings are `model_inferred` and `representsTestExecution` is false.
