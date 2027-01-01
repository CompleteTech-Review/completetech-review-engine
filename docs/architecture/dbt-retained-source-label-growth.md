# dbt retained source label growth

`projectDbtRetainedSourceLabelGrowth` compares caller supplied source label inventories
and model labels across two dbt manifest revisions. It considers only exact model/source
ID pairs reachable in both revisions. A source added to a model in the head revision does
not create a retained source obligation in this projection.

For each retained source, the projection identifies labels present in the head source
inventory and absent from that source's prior inventory. It reports a label only when it
is still absent from the head model's supplied labels. Therefore, a model updated in the
same revision to include the new label produces no finding. When multiple retained
sources add the same missing label, the finding preserves every responsible source ID
and one deterministic head lineage path per source as a bounded witness.

Both revisions require source metadata for every retained pair and model label records
for every requested model. Missing metadata suppresses findings and is diagnosed. A cycle,
unresolved node, incomplete dependency record, or traversal limit on either revision also
makes the model uncertain and suppresses its claims. Label validation and lineage limits
are inherited from `projectDbtClassificationCoverage` and `projectDbtModelLineage`.

Results remain `model_inferred`: this compares supplied records only. It does not parse
SQL, run dbt, access a warehouse, choose classification policy, or establish data flow.
