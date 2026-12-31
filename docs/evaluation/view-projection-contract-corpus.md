# Migration view projection contract corpus v1

The versioned corpus evaluates the offline `compareMigrationViewOutputs` comparator
against complete, caller-normalized public view projections. It covers simultaneous
output removal, retained type change, and relative reorder with exact ordered
column witnesses; insertion that shifts ordinals while preserving relative order;
two schemas with the same view name; and a corrected migration. A deliberately
incomplete projection is rejected and recorded as unresolved outside scoring.

The Vitest replay compares full diagnostic objects one to one, including view
schema and name, removed column and prior ordinal, before and after type, ordered
reorder witnesses, and all source references. Across the four complete cases,
there are 5 expected diagnostics: 5 true positives, 0 false positives, and 0 false
negatives, for local precision 1.00 and recall 1.00. The wrong-schema negative
control keeps the column names but changes one view schema; it yields 1 true
positive, 1 false positive, and 1 false negative (precision 0.50, recall 0.50).
The incomplete projection is one unresolved case and is not scored.

These results describe five synthetic fixture cases for this comparator's narrow
projection-output contract. They do not establish specialist quality, production
performance, a per-agent evaluation floor, or a release threshold. External
evaluation repositories and release thresholds remain outside this local replay;
any floor or release target requires the repository owner’s decision.
