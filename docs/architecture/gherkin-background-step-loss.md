# Gherkin background step loss

`compareGherkinBackgroundStepLoss` compares caller-normalized scenario setup
across two revisions. It considers only stable scenario identities whose
requirement references remain on both sides and resolve to an authorized target.
Each caller-expanded outline row needs its own stable identity to be compared.

## Effective setup and attribution

Feature background steps apply to every scenario in that feature. Rule background
steps apply only to scenarios whose `ruleId` names that Rule. Scenario-local setup
steps are included as well. Step IDs are caller-normalized stable identities;
membership is compared with multiplicity, so duplicate occurrences are retained.
If an identity moves between scopes but its effective count is preserved, no loss
is reported. Deficits are attributed to the previous feature, Rule (including its
ID), or scenario scope.

Incomplete extraction, unexpanded outline rows, or incomplete scenario inventories
produce inconclusive entries and suppress findings for the affected scenario. The
input expansion is bounded to 10,000 normalized records per revision. Inputs and
results are deterministic and offline.

## Evidence limits

Findings remain `model_inferred` and set `representsTestExecution` to `false`.
They describe a difference in supplied normalized setup membership only. They do
not establish that step text is semantically equivalent, that scenarios executed,
or that a test passed or failed. The caller is responsible for authenticating the
snapshots, assigning stable identities, and accurately reporting extraction and
inventory completeness.
