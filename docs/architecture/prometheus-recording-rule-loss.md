# Prometheus recording rule loss comparison

`comparePrometheusRecordingRuleLoss` compares two caller-normalized Prometheus
recording-rule inventories. A recorded series is identified by its ruleset,
group, series name and complete explicit label set. Label order does not affect
identity, while different label values define distinct series. Source file and
line are retained as locations and do not affect identity.

Only complete inventories are compared. An omitted inventory or failed parse
returns `status: incomplete`, identifies the unavailable side and emits no
losses. For a complete head, a prior series with no current match and no new
label set in the same ruleset, group and series family is reported as removed.
When exactly one prior unmatched label set and one current unmatched label set
exist in that family, the result reports a label-set change with both sets of
locations. Multiple possible replacements are reported as ambiguous, with all
candidate locations and no inferred pairing. Exact surviving siblings remain
independent and do not hide a differently labeled series loss. Records repeated
at the same identity and source location are invalid; distinct locations for
the same normalized series are retained.

Inputs are already normalized promtool inventories, with at most 10,000 records
per inventory and 64 labels per record. Names are bounded to 512 characters,
label names to 128, label values to 512, file paths to 1,024, and source lines
must be positive safe integers. Label values are used only for matching and are
never returned. Expressions, rule contents and runtime samples are not inputs.

The result has a `static_tool` evidence ceiling. This internal offline helper
does not run promtool, parse source files, authenticate inventory provenance,
evaluate PromQL, establish inventory completeness, or imply that a recorded
series existed at runtime. Its output describes definition changes only; it
does not claim an alert fired or establish operational impact.
