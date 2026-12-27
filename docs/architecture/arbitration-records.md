# Offline consensus arbitration records

`evaluateAndRecordArbitration` evaluates a nonempty batch using
`evaluateWorkflowConsensus`. Each finding with dissent is passed to the existing
`arbitrateOfflineFinding`, including when majority consensus accepted it. The
existing veto criteria are unchanged. Findings without dissent retain their
consensus result without an arbitration decision. Missing votes remain visible in
the consensus result; missing or unsuitable verifier assessments result in human
review under the offline arbitration rules. An arbitration result is not a merge
or publication authorization.

Every record binds tenant, run, head, finding and sorted evidence references to
its assessment, consensus result and any arbitration decision. The assessment
includes the finding, votes, roster, policy, producer vendor and supplied verifier,
including unsuitable verifier assessments. Inputs and records are sorted where
order is immaterial. Evidence must be explicitly supplied for each finding and any
verifier reference must appear in that evidence. Foreign tenant, run, head or
finding evidence and duplicate findings or evidence references are rejected before
calling the recorder. The caller must authenticate all bindings, identities and
references against trusted execution data: matching strings alone prove neither
tenant authorization nor evidence provenance.

The injected recorder receives the whole batch once and must atomically retain it
or compare it against the already retained batch for the same tenant, run and
head. It must serialize concurrent attempts, return `replayed` only for an exact
match, and return `conflict` for a different batch. Failure, an unknown response,
or conflict yields an incomplete result with no decisions. A thrown error can
represent an uncertain write; the recorder must reconcile that state before
reporting a replay. The caller must not treat an incomplete result as a verdict.
This interface does not implement durable storage, transactions or authorization.

The pure offline arbitration criteria and consensus evaluation existed already;
this bridge supplies the offline routing and recording contract. Live arbitration,
external writes, production recorder integration and review publication remain
outside this work. Product Spec v1.2 comparison and owner decisions on the wider
consensus policy remain open.
