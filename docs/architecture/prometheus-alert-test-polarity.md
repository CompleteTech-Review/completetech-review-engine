# Prometheus alert test polarity

`comparePrometheusAlertTestPolarity` runs the existing promtool alert test
coverage projection separately for the before and after revisions. It compares
only retained alerts with the same rule file, group, alert name and resolved
labels. A baseline passing `no_alert` case is reported as removed when its case
identity no longer has a passing `no_alert` observation in the candidate. The
candidate's remaining passing negative case IDs are preserved, so a renamed
test ID with equivalent observed coverage remains visible. A prior case that
still exists but fails is listed separately in `retainedFailed`.

The comparison reports `lost` only when the candidate projection is available
for the matching alert and resolved labels and no passing negative case remains.
Revision mismatch, unavailable observations, missing rule files, unavailable
rule scope, and changed resolved labels produce `unavailable`; they never imply
absence. An unavailable or stale baseline projection also makes the overall
comparison unavailable, because it cannot establish which negative cases
previously passed. Firing-only baselines are outside this negative coverage comparison.
Output ordering is deterministic and the evidence ceiling remains `static_tool`.

This helper consumes caller-normalized rule inventories and caller-decoded
observations. It does not invoke promtool, parse test files, authenticate input
provenance, or infer production alert behavior.
