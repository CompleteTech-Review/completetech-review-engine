# ShipReady base retarget replay

This offline replay documents
[shipready-base-retarget-replay.test.ts](../../packages/review/test/shipready-base-retarget-replay.test.ts).
It calls `assessRequiredChecksFromReaders` with local readers to model a pull
request whose head SHA stays fixed while its base changes from `main` to
`release/next`, then returns to `main`.

## Inline labels and replay

Both branch projections require `ci/shared`. `main` additionally requires
`ci/main-only`; `release/next` additionally requires `ci/release-only`. A single
synthetic check inventory is reused for all assessments: `ci/shared` succeeds,
`ci/main-only` fails, and `ci/release-only` has no run. Thus each branch has an
independently expected blocker identity, while the changed base changes which
branch rule applies. The return-to-main result must equal the first main result.

The test asserts the exact repository and base passed to every rules reader, the
same head SHA passed to every checks reader, and exact blocker requirement
objects including their context and ruleset provenance. It also starts main and
release reads together and resolves the release read first; each result must
remain associated with its own requested branch.

Inline labels mark the two well-formed branch assessments as blocked with their
branch-specific blocker and no uncertainty. A rejected rules read and a
projection for the wrong branch each carry an `unknown`, empty-blocker,
uncertain label. These controls are not scored as missing-check predictions.

## Local missing-requirement precision and recall

For the two complete assessments, the inline expected missing labels are false
for `ci/shared` and `ci/main-only`, and true for `ci/release-only`. The assessor
predicts exactly one missing requirement, `ci/release-only`. Against those
literal labels, local missing-requirement precision is 1/1 and recall is 1/1.
This tiny deterministic replay measures only the synthetic missing-check
classification; it is not a production evaluation floor or evidence about live
GitHub data. The `ci/main-only` failed run is a blocker but is not counted as a
missing requirement.

## Scope and limits

- Local synthetic reader results only; no GitHub access, credentials, or live
  branch rules are involved.
- No readiness policy, check assessor, production reader, or access behavior is
  changed.
- Rules-read incompleteness and wrong-branch rules are verified as uncertainty,
  independently of the missing-requirement precision and recall calculation.
- The replay does not establish API permissions, atomicity, freshness, or
  production precision and recall. Those require authorized integration and a
  representative labeled corpus.
