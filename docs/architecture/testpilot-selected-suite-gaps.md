# TestPilot selected suite coverage gaps

`buildTestpilotSelectedSuiteGaps` is an internal offline view over the trusted
per-test coverage accepted by `buildTestpilotLineMap`. It accepts an explicit set
of selected test IDs and partitions changed lines into those with a selected
positive witness, those covered only by omitted tests, and those with no positive
observation in any supplied report. The last category includes explicit zero-hit
lines, missing instrumentation, absent files and files absent from all reports.

The helper retains file boundaries and the mapper's exact inclusive ranges and
witness IDs. Selected IDs are sorted in the output; unknown and duplicate IDs are
rejected. Empty selection treats every positive hit as omitted-only, while a full
selection leaves no omitted-only hit. Empty reports yield no-positive-observation
ranges for all changed lines. Overlapping witnesses survive when any one belongs
to the selected set, including when the other witnesses are omitted.

The mapper validates the caller-supplied repository and immutable head binding,
per-test attribution, report IDs, provenance, report bytes and existing size and
work limits. Reports must still be independently authenticated as complete,
isolated executions by a trusted caller; strings and report contents do not prove
execution or identity. No coverage observation establishes a passing test, and
this result must not be used to recommend skipping tests. Contextual data is not
execution evidence. The helper does not call GitHub or run tests and is not
exported from the package entrypoint. Live collection and runtime integration
remain open.
