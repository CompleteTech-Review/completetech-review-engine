# dbt classified source paths

`projectDbtClassifiedSourcePaths` joins `projectDbtModelSourceDelta` with
`projectDbtClassificationCoverage` for the caller supplied head inventory. For each
requested changed model, it returns newly reachable sources with a deterministic
lexicographically smallest head path and the labels supplied for that exact source
ID. A source that was already reachable is not newly added, even if its head path
changed. dbt unique IDs retain package identity.

Missing model labels are attributed only to newly reachable sources that require
each label. A label can therefore remain missing because of an existing source while
also being attributed to a newly added source. Sources without a supplied
classification record appear under `missingClassificationSourceIds`; a supplied
record with an empty label list is known classification information. Missing model
label metadata is reported separately by `unknownModelClassification` and the
coverage diagnostic; missing-label claims are suppressed until model metadata is
present.

Cycles, unresolved nodes, incomplete dependency records, or traversal limits make
lineage uncertain for that model. The projection then suppresses source additions
and all absence based claims, including missing labels and missing source
classifications. Diagnostics remain available to explain the uncertainty.

The result is `model_inferred`. It uses caller decoded manifest records and
caller supplied classification metadata. It does not observe column flow, dbt
execution, or data access; it does not inspect SQL or select classification policy.
