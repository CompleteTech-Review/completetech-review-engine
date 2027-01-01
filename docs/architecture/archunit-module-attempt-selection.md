# ArchUnit module attempt selection

`assessArchUnitModuleAttemptEvidence` selects a caller-authorized final
ArchUnit execution for one module before projecting its normalized JUnit
finding links. The caller provides the authorized installation, repository,
and head scope; a completeness flag; the expected `{ module, runId, attemptId }`;
the exact verified rule identity; and normalized reports carrying those same
three execution identifiers plus an artifact ID.

Run and attempt identity are separate from artifact identity. A selected
attempt may contain several distinct report artifacts, while each artifact ID
must be unique across the entire input. Every report is validated before
selection, including scope, ArchUnit Tier 1 or Tier 2 provenance, identifiers,
and the 20,000 test case limit. Only reports matching all of the expected
module, run, and attempt are passed to the existing module attribution
evaluator. Its exact rule matching, ambiguity handling, and evidence ceiling
remain in force. An earlier failed attempt cannot contribute when the selected
attempt passes, skips, or is missing.

A complete snapshot with no report in the selected attempt is `absent`; a
selected pass, skip, error, or ambiguous repeated rule is `unmatched`. An
incomplete snapshot is `unknown`, including an empty incomplete snapshot. A
single unambiguous failure in the selected attempt can be `matched` and carry
`test_reproduced` evidence. Identically named rules in another module do not
participate.

The input contract assumes the caller has already authorized the expected
final run and attempt, verified the module and report ownership, and bound all
records to the review head. This helper performs no Java execution or report
fetching and does not authenticate those attestations or wire them into live
projection. Customer CI provenance, upload admission, and live freshness
remain open responsibilities for their maintainers and owner.
