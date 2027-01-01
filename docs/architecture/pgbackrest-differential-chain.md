# pgBackRest differential chain review (RecoveryGuard)

`reviewPgBackRestDifferentialChains` assesses caller-supplied normalized retained
full and differential backup IDs for one exact stanza and repository. Each retained
differential declaration carries its explicit full parent, policy rule reference, and
source file and line. A full parent counts as retained when any full declaration in
the same scope retains that ID, including through another policy rule. Reused IDs in
other stanzas or repositories do not satisfy the parent relation.

A single consistent parent found in the retained full inventory is `parent-retained`.
When the inventory is complete and that parent is not retained, the result is
`parent-absent`. If the inventory is incomplete and the parent was not observed, the
result is `unknown` with both `incomplete-inventory` and `parent-not-observed`.
Multiple declarations of the same retained differential ID that name different
parents are contradictory ancestry and remain `unknown`; the report preserves all
parent IDs, rule references, and source locations.

A missing inventory produces no per-differential assessments and report-level
`missing-inventory` uncertainty. Inputs are bounded to 10,000 full declarations and
10,000 differential declarations, and are validated before assessment. Results,
policy references, parent IDs, and source locations are sorted deterministically.

This standalone helper uses bounded offline inputs and emits only `model_inferred`
evidence. It does not parse configuration, infer implicit pgBackRest defaults, run
pgBackRest, query a repository, or establish backup execution or recoverability. The
caller is responsible for binding normalized observations and source coordinates to
the reviewed configuration snapshot.
