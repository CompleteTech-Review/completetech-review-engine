# PipelineGuard paged history evaluation corpus

`packages/evidence/test/pipeline-history-corpus.test.ts` is an offline evaluation
suite for `readPipelineRunHistoryPages`. It feeds the adapter synthetic normalized
Actions records and explicitly labels workflow-level state separately from each
run's latest outcome.

The corpus includes a failed attempt followed by a successful rerun on another
page, a run whose latest attempt is pending, multiple runs for one workflow, an
expected workflow with no observed run, foreign-head success, and history without
explicit terminal confirmation. The same records are split into different page
sizes to verify that pagination boundaries do not change workflow or run labels.

Completed conclusions are scored by `(workflowId, runId)` and conclusion. The
scorer reports matches, misses, and extra completed conclusions, so a conclusion
attached to the wrong run cannot count as a match. A deliberately changed expected
conclusion produces one miss and one extra; an expected run with no observation
produces a miss. Pending runs are labeled at run level and do not enter the
completed-conclusion score. Truncated history labels the workflow incomplete even
when an observed run record itself has a completed conclusion.

This suite measures reader projection behavior only. It does not access GitHub
Actions, define policy thresholds, register a CI gate, or establish an evaluation
floor for PipelineGuard.
