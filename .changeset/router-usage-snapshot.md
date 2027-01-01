---
'@ctr/model-registry': patch
---

Capture `response.usage`, `inputTokens`, and `outputTokens` once in `executeRouterStage` before validating token bounds so a routing decision is only recorded from one consistent observation of model usage.
