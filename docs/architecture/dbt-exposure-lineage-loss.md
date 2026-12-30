# dbt exposure lineage loss

`projectDbtExposureLineageLoss` compares caller-decoded dbt manifest dependency IDs for retained exposures. It walks from each retained exposure through normalized `depends_on.nodes` references to qualified source IDs, using the same 5,000 record, 20,000 edge, and 10,000 traversal-step bounds as dbt model lineage.

A source is reported as lost only when both the prior and current walks complete without unresolved nodes, missing dependency input, cycles, or a traversal limit. Each result includes the exposure ID, source ID, and one prior path as an example. A remaining route to a source, including another side of a diamond, keeps that source reachable. Intermediate model redirects are followed in each manifest independently. IDs are compared in full, so package-qualified sources with the same name remain distinct.

Results are `model_inferred`. They describe a difference in manifest reachability only; they do not inspect SQL, run dbt, or establish that a source or data was deleted. An incomplete walk produces diagnostics and no loss assertion for that exposure.
