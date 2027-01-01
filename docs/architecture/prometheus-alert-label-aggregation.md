# Prometheus alert label aggregation evidence

`packages/evidence/src/prometheus-alert-label-aggregation.ts` is an internal,
offline comparator for caller-normalized label-name sets on retained alert
identities `(file, group, alert)`. Each revision supplies its input labels,
declared required routing labels, optional ordered grouping steps, and names of
labels assigned statically after aggregation. A grouping step retains only its
listed names; omitting grouping or supplying an empty list means no aggregation
steps. A name absent from a grouping selection is treated as removed, including
an unknown name supplied by the caller.

The comparator considers a required label only when it is present in the prior
revision's computed output. It reports the first step that drops the label if
the final output still lacks it. When a final static assignment restores a
dropped label, it emits a distinct restoration diagnostic. Labels that were
already absent in the prior output are not reported. Diagnostics contain names
and step numbers, never label values, and are sorted deterministically. Counts
and name sizes are bounded; conflicting identities make the result
inconclusive. Results are capped at `static_tool` evidence.

Inputs must be normalized by the caller. This helper does not parse YAML or
PromQL, infer grouping behavior from Prometheus configuration, evaluate label
values, or contact Prometheus. It establishes only the declared label-presence
flow represented by the supplied bounded data.
