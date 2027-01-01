# Catalog floor coverage report

`reportCatalogFloorCoverage` summarizes independently supplied per-agent floor
definitions and measured TP, FP and FN counts against the canonical
`AGENT_CATALOG`. It returns one row per catalog key in catalog order. Precision
is TP/(TP+FP), and recall is TP/(TP+FN); both denominators must be positive.
Targets are inclusive and compared exactly against their shortest decimal
representation, so a score exactly on both targets is a success even when
floating point division would round the displayed ratio. Display ratios remain
ordinary JavaScript numbers.

Each floor carries its own `floorRevision`, `corpusRevision` and
`specialistRevision`. A measurement carries the corpus and specialist revisions
used to produce its counts. Different corpus or specialist revisions yield
`incomparable_revision`; floor revisions identify the independently supplied
definition and do not imply that the floor was approved. Missing floors,
measurements, and revision mismatches remain distinct from below-target and
successful measurements. Unknown agents, duplicate records, malformed
revisions, invalid targets, invalid counts and zero denominators are rejected.

The report measures quality only. It does not evaluate manifest conformance;
conformance evidence must be reported separately. It assigns no real targets,
does not count policy-only or tool-only tests as model evaluation, and does not
enable a CI gate or claim M3 milestone acceptance. The synthetic test uses all
30 canonical keys and includes omitted, stale, invalid-denominator and exact
boundary cases; those tests demonstrate report behavior, not specialist model
quality.
