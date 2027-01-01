# SQLFluff file outcomes corpus v1

This offline fixture evaluates `mapSqlfluffJsonAdmission` against SQLFluff
`3.4.2`. The mixed migration includes a clean file, two diagnostics on a file
with one changed line, a parsing failure, and a templating failure. File outcome
labels are compared separately from diagnostic occurrence labels: failed files
remain failed with no diagnostics and cannot be counted as clean. SQLFluff
coordinates are one-based; a finding on line 19, immediately before the changed
line 20, is matched to the changed file, while a finding beginning on line 20
matches the changed line.

The corrected revision has successful empty output for all four files. Missing
file output and conflicting `PRS`/`TMP` codes are unavailable cases because the
adapter rejects them; they are excluded from local diagnostic precision and
recall. For the two available cases, the fixture reports local precision 1.0
and recall 1.0 (2 true positives, 0 extras, 0 misses). A deliberately perturbed
position label yields 0.5 precision and 0.5 recall (1 true positive, 1 extra,
1 miss), and duplicate occurrences are consumed one to one.

These are fixture-level measurements of the offline mapper, not a DataGuard
quality floor or a claim about live SQLFluff execution. Tool provenance,
external evaluation data, and live integration remain unproven.
