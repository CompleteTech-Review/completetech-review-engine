# Recorded catalog measurements

`recordedCatalogMeasurements` connects validated recorded receipts to
`reportCatalogFloorCoverage` for one caller-selected catalog agent cohort. The
caller supplies the floor, an independent corpus digest and corpus revision, the
specialist revision, and exact agent, preset, and model version pins. The selected
agent name must match the catalog entry identified by the floor's agent key, and
the supplied revisions must match the floor.

Receipts are first checked and grouped by `groupedReceiptReport`. Only a group
matching every supplied digest and version pin contributes counts. Receipt groups
with other corpus, agent, preset, or model pins are counted as mismatched and are
never combined with the selected cohort. The existing grouped report validates
replays and configuration bindings; incomplete runs remain listed in the evidence
summary. A selected cohort with no completed runs is reported as incomplete. An
absent cohort, an ambiguous cohort, and a cohort whose precision or recall
denominator is zero have distinct evidence statuses and produce no measurement.

Usable completed counts are supplied to `reportCatalogFloorCoverage`, which
calculates precision and recall from aggregate counts against the explicit floor.
The report records missing measurements when evidence is absent or unusable. Floor
values are caller supplied; this report defines no quality target, enables no CI
gate, and reads no external evaluation repository. The tests use synthetic
PipelineGuard and TestPilot receipts and establish behavior only for those offline
fixtures.
