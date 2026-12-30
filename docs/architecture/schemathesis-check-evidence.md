# Schemathesis check evidence adapter

`evaluateSchemathesisCheckEvidence` is an internal, offline adapter for bounded,
caller-normalized Schemathesis check observations. Its caller must independently
authorize the run, verify the current installation, repository and exact head,
establish completeness, and supply trusted links from a finding to a case identity,
operation and check name. The adapter requires every finding and observation to bind
to that same head. It does not parse native Schemathesis output, infer its wire
format, execute requests, read request bodies, authenticate a caller, or change
uploads.

An observation is linked only when its case identity, operation, check name and head
all equal a trusted finding link. A failure for another operation, generic test error,
or skipped example cannot promote a finding. Passed and skipped linked outcomes may
be shown as matching CI evidence but do not establish reproduction. Conflicting
duplicate observations and duplicate links are rejected. Generated examples retain
their caller-provided evidence identity in each finding's `evidenceIds` result.
Promotion and availability wording come from `evaluateApiShieldCi`; an already
stronger evidence level is retained, and a complete empty run reports that no CI
evidence is available.

This helper does not establish whether a run is complete or whether a finding link
is true. Trusted integration, current-head authorization, source normalization and
product wiring remain prerequisites for live use. The authoritative owner decision
on report fields permitted outside customer CI and on any runtime verification
beyond reproduced contract checks remains open.
