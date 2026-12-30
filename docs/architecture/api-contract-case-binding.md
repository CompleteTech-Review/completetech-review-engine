# APIShield normalized contract case binding

Issue #510. `bindApiContractCases` adapts a complete, normalized Schemathesis,
Pact or Newman snapshot to the existing offline `evaluateApiShieldCi` policy.
Inputs are bounded and strict: reports contain only a stable report ID, tool,
case IDs and outcomes. Report text, annotation labels and arbitrary report fields
are rejected and never interpreted as evidence.

The caller supplies one installation, repository and head scope for the request,
authorized finding inventory and snapshot. The adapter requires exact scope
equality before evaluation, and requires the complete inventory to represent
that same head. The caller must obtain and authorize that inventory and snapshot
independently; this function does not authenticate either source or check the
live GitHub head.

Associations are separately supplied using the scoped `(reportId, caseId)` key.
This preserves identity when case names repeat in different reports. Duplicate
report IDs, duplicate case identities within a report, repeated associations,
unknown cases and findings, and scope mismatches are rejected. Every normalized
case is included in the evaluated evidence; only a failed case with an explicit
association can raise its finding to `test_reproduced`. Passed and skipped cases
can be associated for display but do not promote evidence. Unlinked failures
cannot establish reproduction. An empty complete snapshot produces the existing
confirmed absence wording in both finding cards and the summary.

Callers are responsible for verifying that tools actually ran, that outcomes
are trustworthy and tied to the supplied head, that the association is a valid
finding correlation, and that existing finding evidence levels have authorized
provenance. This adapter does not parse native reports, prove runtime behavior,
upload evidence, make external calls, or activate an integration. It does not
interpret annotations as test evidence. Live-head revalidation, authorization,
upload activation and product wiring remain separate work.
