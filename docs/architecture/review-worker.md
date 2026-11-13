# Review worker scaffold

The Temporal worker currently prepares a stable review identity and returns an
incomplete review result. It does not execute agents, invoke the mock review
pipeline, persist a review run or publish a GitHub review. This scaffold does not
satisfy the M0 integration gate (#341 and #256).

`reviewWorkflow` calls `prepareReview` followed by `completeReview`. The latter
retains its activity name but returns:

```json
{
  "reviewId": "<derived review identity>",
  "headSha": "<requested head SHA>",
  "status": "incomplete",
  "reason": "review_execution_not_configured"
}
```

`agentCount` is preparation metadata, not evidence that agents ran. A positive
count therefore cannot turn this result into `completed`. A future completed
review with zero findings must be backed by actual execution; zero findings and
unexecuted work are different outcomes.

The returned status describes the review. The Temporal workflow invocation can
finish normally while returning this incomplete result. No persisted terminal
review state or GitHub check conclusion is produced by these activities, and
previously completed workflow histories are not rewritten by this source change.

The worker result type exposes only the implemented incomplete variant. Future
execution integration must define and verify its completed result before adding
it to this contract. No original specification execution-status table is inferred
here (#236). The narrow false-completion fix is tracked by #1066; broader run-state
and integration acceptance remain in #342 and #341.

`apps/worker/test/activities.test.ts` covers preparation identity, incomplete
completion and a positive agent count. `apps/worker/test/workflows.test.ts` runs
the real activities through an in-process proxy to verify result propagation. It
does not test a live Temporal service or persisted history.
