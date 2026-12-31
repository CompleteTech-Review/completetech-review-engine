# Prometheus alert annotation value reference comparison

`comparePrometheusAlertTemplateValues` compares complete caller-normalized
inventories for retained Prometheus alerts. The caller supplies stable relative
file, group and alert identities, each annotation key and source coordinate, and
an ordered sequence of parsed template parts. A part is an explicit evaluated
sample value reference, a label reference, literal text, or an unsupported
construct. Literal content is accepted for normalization but is never returned.

Matching uses file, group and alert identity, then annotation key. A diagnostic
is emitted only when a retained annotation had one or more explicit value
references before and has none after. Label references do not count as values,
and dollar text in a literal part does not count either. Additional formatting
or literal text has no effect. Removed annotations and removed alerts are outside
the comparison. Unsupported constructs for a matching annotation produce an
inconclusive diagnostic instead of a loss claim. An incomplete inventory makes
the comparison inconclusive. Results preserve before and after annotation
coordinates and omit rendered contents and literal template text.

The caller must parse templates using its supported Prometheus template
semantics and mark constructs it cannot classify as `unsupported`; this helper
does not parse templates, execute PromQL, resolve labels, render annotations,
or send notifications. Its evidence ceiling is `static_tool`. It assumes the
caller has identified complete inventories and normalized formatting into
explicit parts. It cannot prove that a reference renders to a non-empty value,
that a rule fires, or that an operator receives an alert.
