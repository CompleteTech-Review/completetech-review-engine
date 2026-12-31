# Prometheus group removal evaluation corpus

`prometheus-group-removal-corpus-v1` is a fictional paired inventory fixture
for the existing alert-loss and recording-rule-loss helpers. The test projects
the same base and head rule declarations independently into each helper. The
fixture removes the `retired` group, keeps an alert and a recording rule with
the same name in another group, preserves a same-group alert and recording
rule moved to different files, and distinguishes recording series by their
complete label sets. It also checks a prior alert declared in two files and
retains both exact locations in the result.

The independently labeled alert observations score 2 true positives, 0 false
positives and 0 misses: precision is 2/2 = 1.00 and recall is 2/2 = 1.00. The
recording observations score 3 true positives, 0 false positives and 0 misses:
precision is 3/3 = 1.00 and recall is 3/3 = 1.00. These scores are computed
separately with one-to-one matching over the complete labels and prior
locations. Changing one expected recording label produces 2 true positives,
1 false positive and 1 miss, for precision and recall of 2/3.

Reversing either inventory leaves both scores unchanged. Omitted and
parse-failed inventories are checked on both sides and yield `incomplete` for
both helpers, with no disappearance or removal treated as a clean comparison.
Those unavailable inputs are excluded from precision and recall; their
unavailability is reported separately by the test.

This measures only the small fictional static fixture. The helpers consume
caller-normalized declarations; the test does not parse Prometheus files,
evaluate PromQL, run promtool or claim monitoring ran. Inventory completeness,
authenticity, runtime series existence and operational impact are unavailable
to this corpus. It does not set quality floors or change CI policy.
