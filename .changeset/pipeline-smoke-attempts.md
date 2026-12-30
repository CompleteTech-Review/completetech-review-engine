'@ctr/review': patch
---

Add a private offline adapter that binds verified disposable deployment smoke
attempts to the expected deployment, environment, head and finding before
projecting evidence through the shared PipelineGuard evaluator.
