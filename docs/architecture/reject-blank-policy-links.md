# Finding identity in CI evidence

PolicyAudit, ScaleArchitect and DataSteward assess trusted offline snapshots. A
finding ID and each evidence finding ID must contain at least one character that
is not JavaScript whitespace. They remain opaque: validation does not trim,
normalize or change case, and association still requires exact string equality.
Existing length bounds remain in force. These schemas require string links; they
do not accept null as an unlinked record.

Previously the assessors already checked review scope and promoted only matching
reproduced observations, with existing tier and outcome rules. This validation
prevents a blank identity from creating a false match; it does not establish that
a nonblank link is authentic. The caller remains responsible for authorization,
provenance, execution, current head, completeness and the association itself.
Live CI integration and owner acceptance of the broader specialist features remain
outside this offline change.
