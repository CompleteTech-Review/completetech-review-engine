---
'@ctr/model-registry': major
---

Callers of `executeRouterStage` must now supply the admitted GitHub repository ID
(`repositoryId`) and pull request number (`pullNumber`) in `TrustedRouterStageBinding`,
even without linked issues. The stage rejects mismatched review scopes before
reading receipts. Adding these fields changes the input digest, so replaying a run
recorded before this change will conflict with its stored receipt.
