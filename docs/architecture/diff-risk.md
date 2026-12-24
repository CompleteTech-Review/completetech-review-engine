# Offline diff risk score

<!-- ctr-key: CTR-E07-F04-T02 -->

`scoreDiffRisk(input, rubric)` accepts repository-relative paths, the count of
added and deleted lines and a sensitivity key for the same diff. It uses the
[changed-area classifier](changed-areas.md) to deduplicate the path set and
identify the affected areas. The caller supplies both names when a file is
renamed or copied. A file with zero changed lines can still contribute an area.
The scorer accepts up to 600 path entries to accommodate two names per file in
the 300-file capture-only profile. Worker-compatible admission has a separate
100-file limit. [Snapshot admission](../operations/snapshot-admission.md)
documents both profiles. Canonical Git paths can contain literal colons.
Backslash aliases require a path without a drive prefix. After replacing
backslashes and removing leading `./`, a path must be a relative file path of
at most 4,096 UTF-8 bytes. The supplied path length is also checked before
normalization.

The caller selects the `weighted-sum-v1` method and supplies a rubric version,
one weight per changed area, a weight per changed line and a table of sensitivity
weights with at most 100 entries. The score adds each distinct affected area's
weight once, the count times the per-line weight and the selected sensitivity
weight. Counts, weights and the result must be nonnegative safe integers.
Incomplete or duplicate weight entries, unknown sensitivity keys and overflow
reject the request.

The result contains the score, normalized inputs, taxonomy version, affected
areas and full rubric. Both weight tables have a stable order for replay
independent of the input order. The tests supply their own weights and use
synthetic paths and sensitivity keys.

The worker's [admitted file analysis](admitted-file-analysis.md) records the
score with the inputs and rubric before planning required agents. Using this
in production requires approval of the scoring policy
and sensitivity source, comparison with Product Spec v1.2 when recovered in
#236, and an approved base policy. Runtime routing must preserve mandatory disciplines under
CTR-REQ-003 and the [replacement contract](../spec/replacement-contract-v1.md).
