# Radon complexity evidence

`projectRadonComplexity` projects caller decoded Radon function and method observations
into bounded CleanCode evidence. The caller supplies an authenticated pinned Radon
version, the reviewed file set, changed line ranges, an explicit integer threshold,
and exactly one measured or parsing error outcome for every reviewed file. An
observation includes a validated name, start and end coordinates, and a nonnegative
integer cyclomatic score. Scores equal to the threshold are within the threshold;
only larger values become violations. Each violation carries its measured score,
location, Radon version, `static_tool` evidence level, and changed line classification.

Parsing error files are returned separately from successfully measured files,
including measured files with no functions or no violations. Missing, duplicate, or
unreviewed file outcomes are rejected so an incomplete report cannot look clean.
This internal projector does not parse source, run Radon, authenticate the caller's
version claim, or establish that the supplied report is complete in Radon's terms.
The caller remains responsible for tool execution, version pinning, reviewed-file
selection, and report completeness. It does not change PerfLens or choose a default
threshold. No Radon execution or live integration was available in this offline work.
