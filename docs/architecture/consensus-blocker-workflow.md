# Reproduced blockers through consensus workflow mapping

The focused core integration test
[`consensus-blocker-workflow.test.ts`](../../packages/core/test/consensus-blocker-workflow.test.ts)
passes the decision returned by `evaluateWorkflowConsensus` into the same
`deriveWorkflowState` and `mapWorkflowStateToCheck` helpers exercised by
`spend-caps.test.ts`. It covers both supported strategies, `all` and `majority`,
using an open blocker with `test_reproduced` evidence under the default blocking
policy. Mixed records include agreement, dissent and abstention; incomplete records
exercise the missing vote path. Reversing voter order produces the same result.

The test demonstrates the distinction between consensus and authority: majority can
accept a finding while the default policy decision remains blocking. In both
strategies, the finding stays visible in `findingEvaluations`, the workflow becomes
`changes_requested`, and the check concludes `failure`, including when the failure
mode is `fail_open`. The resolved-finding contrast is nonblocking under the policy
and maps through a unanimous consensus to `approved_with_notes` and check `success`.

Evidence: `pnpm --filter @ctr/core exec vitest run
test/consensus-blocker-workflow.test.ts --maxWorkers=1` passed (3 tests). This is
offline unit evidence for the existing pure helpers; it does not establish that a
runtime interpreter, persistence layer or publisher invokes them. Product Spec v1.2
§16 remains unavailable, so coverage of additional consensus policies and comparison
with that source remain open for the owner and engineering.
