# Catalog conformance summary

`reportCatalogConformanceSummary` combines the offline quality coverage report
with independently supplied manifest conformance outcomes for the canonical
`AGENT_CATALOG`. It returns one entry per catalog key in canonical order and
keeps quality status separate from conformance status. Missing floors,
measurements, and conformance results, stale conformance revisions, failed
conformance, and missed floors remain distinguishable.

Each conformance outcome explicitly names the `specialistRevision` whose
manifest was checked. When a measurement exists, that revision must match the
measurement's `specialistRevision` for conformance to count as current. A
positive summary requires all thirty canonical agents to have a measurement
that matches a supplied floor and meets both thresholds, plus a passing
conformance outcome for the same specialist revision.

The helper treats floors, measurements, and conformance outcomes as
caller-supplied evidence. It validates shapes, canonical keys, uniqueness, and
revision labels, but does not authenticate inputs, inspect manifests, or prove
that the named specialist ran. Callers are responsible for deriving accurate
revision metadata and conformance outcomes from their independent checks. This
report assigns no evaluation targets, does not activate CI, and does not claim
M3 acceptance. The synthetic tests exercise aggregation behavior only.
