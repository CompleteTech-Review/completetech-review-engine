# Rule validation and alert test evaluation corpus

`rule-validation-test-corpus-v1` is a fictional replay of
`joinPromtoolRuleTestEvidence`. It independently labels rule-file status,
per-alert test status, overall completeness and the `static_tool` evidence
ceiling. Cases include a checked file with negative-only observations, passing
firing observations with missing rule output, two groups sharing an alert name,
a firing label mismatch, a same-name observation attributed to the wrong group,
and observations from a different revision.

The replay matches full rule-file path and status, and full file, group, alert,
rule-file status and test status for each alert, using one-to-one matching. On
the five comparable cases, file attribution scores 5 true positives, 0 false
positives and 0 misses (precision 1.00, recall 1.00). Alert attribution scores
6 true positives, 0 false positives and 0 misses (precision 1.00, recall 1.00).
Changing the independently labeled firing label mismatch to `covered` gives 5
true positives, 1 false positive and 1 miss (precision and recall 5/6). The
different-revision case is reported separately as unavailable and excluded
from both scores.

The wrong-group case has the same alert name as the changed rule but remains
untested because its full file, group and alert identity does not match. A
checked rule file and a passing alert test remain independently visible when
the other side is incomplete or has a label mismatch. These are synthetic
caller-normalized observations; no Prometheus service, PromQL evaluation or
promtool process ran. Revision authenticity, inventory provenance and live
monitoring behavior are outside this replay. It sets no quality floor and
changes no production code.
