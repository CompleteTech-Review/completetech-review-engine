# Discipline cost observation binding

`disciplineCostByPr` captures its corpus and input rows into JSON snapshots before
calling either `disciplineReceipts` or `baselineCostEvidenceReport`. Each document
is checked with `evaluationDocumentDigest` and copied independently, keeping the
recorded document size bound in force for every row. Sparse arrays, accessors,
serialization hooks, and non-JSON values remain rejected.

Validation, discipline grouping, configuration digest calculation, and PR cost
aggregation all use that same captured input. A later read of a caller-owned array
or property cannot replace a mapping, observation, receipt, assignment, or
configuration between validation and reporting. Run and case identity stays bound
together, so repeated case IDs in different runs remain distinct, and model
versions stay in separate groups.

Coverage behavior and the report shape remain unchanged: incomplete runs are
reported, missing observations leave a group unmeasured, and a complete
discipline/configuration group has the same totals as the baseline cost evidence
report for its selected cases. This remains an offline report over caller-trusted
synthetic receipts; it does not authenticate evidence or contact live systems.
