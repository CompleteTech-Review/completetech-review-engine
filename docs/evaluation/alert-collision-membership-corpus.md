# Prometheus alert collision membership corpus

`alert-collision-membership-corpus-v1` is a fictional paired inventory fixture
for `comparePrometheusAlertCollisions`. Its expected results are independently
labelled collision groups with their full ordered member locations. The test
compares complete group output and scores each `(source, alert, labels,
location)` membership once; it does not expand groups into alert pairs.

The fixture covers a group that loses one declaration and gains another in the
same PR while retaining an unchanged witness, removal of a distinguishing
static label, equivalent label order, an unchanged pre-existing collision,
matching names in distinct sources, a recording rule decoy, dynamic labels and
an incomplete inventory. Three new groups contain six expected member
observations. The local Vitest replay returned 6 true positives, 0 false
positives and 0 misses: precision 6/6 = 1.00 and recall 6/6 = 1.00. Replacing
one expected member location with a nearby rule yields 5 true positives, 1
false positive and 1 miss: precision and recall are both 5/6 (about 0.83).

Dynamic-label and incomplete-inventory replays are reported separately as two
uncertain cases and are excluded from precision and recall. They produce no
known collision groups. These local scores describe only this small fictional
fixture and comparator replay. The comparator consumes caller-normalized
declarations; this evaluation does not parse Prometheus files, evaluate
PromQL, establish inventory provenance, infer alert firing, or test
Alertmanager behavior. It sets no quality floor and changes no external
evaluation or gate.
