# ModelGuard evaluation retry evidence

`adaptModelGuardEvaluationRetries` is an internal offline adapter for bounded,
normalized promptfoo and DeepEval fixture records. The caller supplies the
verified evaluation revision, case, selected output and attempt, along with the
finding and review scope. A record is eligible only when all four identities
match the selected output. Reusing a case name in another revision or selecting
a later output therefore cannot carry an earlier assertion into the result.

The caller must provide two independent links: one to the selected output and
one correlating that output with the finding. Both links must match the selected
revision, case and output, and bind to the reviewed head. Without either valid
link, the adapter returns no observations. A selected output with no available
assertion records is represented as inconclusive; no selected output and no
links yields an empty evidence list, preserving the distinction between
unavailable selected evidence and complete absence. Failed assertions become
`reproduced`; passed and inconclusive outcomes remain distinct. Conflicting
outcomes or evidence references for one assertion identity are rejected.

The adapter returns only scope, finding, tool, tier, source, outcome and opaque
references suitable for `assessModelGuardCi`. Fixture prompt, generated output
and raw message fields are discarded. It does not run a model, fetch reports,
authenticate links or define a vendor schema. Its inputs and link assertions
must be verified by the caller; this helper is not a trust boundary.
