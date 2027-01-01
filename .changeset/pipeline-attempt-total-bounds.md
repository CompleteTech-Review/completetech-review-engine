---
'@ctr/evidence': patch
---

Reject missing-attempt and observed-attempt totals exceeding `Number.MAX_SAFE_INTEGER` with `PipelineRunHistoryError('size_limit')` in `assessPipelineAttemptCoverage` across both workflow and overall aggregation.
