# Rejected consensus readiness cases

Refs #436. This separate synthetic corpus exercises rejected consensus signals
without changing the readiness smoke fixture, policy, publisher, or model quality
thresholds. The regression is in
[`readiness-rejected-consensus.test.ts`](../../packages/evaluation/test/readiness-rejected-consensus.test.ts),
and its inputs and literal policy expectations are in
[`readiness-rejected-consensus-v1.json`](../../packages/evaluation/test/fixtures/readiness-rejected-consensus-v1.json).

## Policy distinctions

- **Disagreement** is a finding lifecycle outcome. A rejected signal moves a
  finding to `rejected`; by itself it does not request human review or make an
  advisory workflow disputed. A later rejection after acceptance also ends in
  `rejected`.
- **Incomplete work** means required evidence or execution is missing or failed.
  It takes precedence over readiness from findings and requires follow-up; it is
  separate from an agent rejecting a finding.
- **Approval** is derived from the whole workflow. An advisory finding with a
  rejected signal can remain `approved_with_notes`; a blocking finding remains
  `changes_requested`. `inconclusive` adds a sticky run-level dispute requiring
  human review, even if a following rejection moves that finding lifecycle to
  `rejected`.

The cases include advisory and blocking findings with isolated rejection,
acceptance then rejection, rejection then acceptance, and inconclusive then
rejection. The documented lifecycle allows acceptance then rejection and ends
rejected. It currently rejects acceptance after rejection as an invalid
`rejected` to `confirmed` transition. Accordingly, the suite asserts that
boundary as an error and runs `runReadinessEvaluation` over the other eight
cases to compare all six expected fields. Those eight cover all five corpus
classes. The after-rejection acceptance rows remain in the fixture as explicit
inputs, but cannot produce six actual fields under the current lifecycle.

For the evaluated cases, the suite also checks human review via `requiresHuman`,
reviewed-workflow counts, and dry-run publication (`actualWrites: 0` and planned
approval count). A one-field in-memory expectation mutation must fail the policy
floor and identify its case and `blocking` field. This is deterministic offline
policy evidence; `modelQuality` remains `not_measured`.
