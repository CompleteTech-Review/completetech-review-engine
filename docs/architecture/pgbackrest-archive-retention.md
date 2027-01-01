# pgBackRest archive retention comparison (RecoveryGuard)

`comparePgBackRestArchiveRetention` compares caller-normalized archive retention
settings in two revisions. The helper is internal to `packages/evidence/src` and is
not added to package exports.

Each input supplies exact stanza and repository scopes, archive retention records,
source locations, and an `effectiveDeclaration` flag. Callers must set that flag only
after resolving the effective declaration for the supplied scopes. A scope with no
record is interpreted as absent only when this resolution is explicit on that side;
an omitted or inherited-but-unresolved setting yields an incomparable result. Supply
scopes explicitly to compare an absent setting when neither side has a record.

Counts are compared only when both sides have one unambiguous, valid positive integer
and the same archive retention type (`full`, `diff`, or `incr`). A smaller count is a
reduction, a larger count is an increase, and an equal count is unchanged. Type
transitions, malformed counts, conflicting records, unresolved settings, and changes
between absent and declared settings are incomparable. Matching uses the exact
stanza/repository pair, so repositories and same-named repositories in other stanzas
remain separate. Source locations are retained in each assessment.

Every report is `model_inferred`. The helper does not infer recovery windows, inspect
backup contents, choose objectives, establish backup success, or perform restores.
