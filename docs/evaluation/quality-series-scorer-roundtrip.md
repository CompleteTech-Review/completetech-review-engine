# Quality series scorer roundtrip

`fixtures/evaluation/quality-series-scorer-roundtrip-v1/fixture.json` is a
synthetic, shared contract fixture for the evaluation scorer and dashboard
preview. It contains trusted finding provenance, run preset metadata, user
feedback signals, observation boundaries, and expected points calculated
directly from those inputs.

At the first boundary, revision `rev-1` has one accepted, one rejected, and one
undetermined finding, so its precision is `1 / (1 + 1) = 0.5`. At the second
boundary, the later accepted signal changes the second finding from rejected to
accepted, giving `2 / (2 + 0)`; the third finding remains undetermined. Revision `rev-2` has one rejected finding and
precision zero at both boundaries. The group without provenance or a preset has
null dimensions and one undetermined finding, so its precision is unavailable.

The evaluation roundtrip test passes the fixture inputs to
`scoreFeedbackPrecisionSeries` and compares the complete result with the
hand-calculated expected points. The web roundtrip test imports only the JSON
fixture and renders its expected points through `AgentSeries`; it has no
dependency on the evaluation package. The preview's existing fictional points
remain the component default. This checks offline data compatibility and does
not establish production feedback capture or live dashboard integration.
