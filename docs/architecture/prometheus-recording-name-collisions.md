# Prometheus recording name collision comparison

`comparePrometheusRecordingNameCollisions` compares complete, caller-normalized
recording-rule inventories and reports newly overlapping static outputs. An
output identity is the independently supplied `source`, recording metric name,
and canonical set of output label name/value pairs. Label pairs are sorted and
encoded as pairs, so label order does not affect identity and ambiguous string
concatenations cannot merge distinct outputs. Each witness retains the source,
metric, labels, and sorted group, file, and line locations for every producer.

A collision is returned when at least two declarations in `head` share an
output identity and at least one producer does not have an identical
`source`, group, metric, labels, file, and line declaration in `base`. Existing
collisions that remain unchanged are omitted. A same-named alert rule does not
participate: this comparison accepts recording-rule declarations and identifies
their output metric directly.

## Inputs and bounds

- Inventories may be `complete`, `omitted`, `parse_failed`, or `incomplete`.
- A complete inventory has at most 10,000 recording-rule declarations.
- Source, group, and metric names are safe identifiers of at most 512
  characters. Files are relative paths of at most 1,024 characters and lines
  are positive safe integers.
- Each declaration has at most 64 unique labels. Label names match
  `/^[A-Za-z_][A-Za-z0-9_]{0,127}$/`; values are at most 512 characters and
  contain no ASCII control characters.
- Exact duplicate inventory records are rejected.
- Output is capped at 1,000 collision groups and 100 sorted locations per
  group; truncation flags identify either cap. Dynamic declaration witnesses
  are capped at 100.

## Limits

An omitted, failed, or incomplete inventory yields `status: 'uncertain'` with
`reason: 'incomplete_inventory'`. A label value containing Go template
delimiters (`{{` or `}}`) yields `status: 'uncertain'` with
`reason: 'dynamic_labels'`; no collision is asserted in either case. The
evidence ceiling is `static_tool`. This internal `@ctr/evidence` comparison
does not parse rule files, evaluate PromQL, or establish that a sample was
written. The caller must independently resolve each static output label set
and establish inventory completeness and provenance.
