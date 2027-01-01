# Finding evidence head binding (offline preview)

The offline finding detail preview binds evidence records to the exact finding ID and reviewed commit SHA using the core `@ctr/core` `FindingSchema` contract.

## Projection contract

`apps/web/app/dashboard-preview/finding/finding-detail.tsx` exports `projectFindingDetail` and `FindingDetailView`.

- **Synthetic heads**: `PREVIEW_CURRENT_HEAD_SHA` (`abc1234...`) and `PREVIEW_REVIEWED_HEAD_SHA` (`def5678...`) are 40-character lowercase hex SHAs matching the short heads displayed by `ReviewSummary`.
- **Finding lookup**: Only a single non-empty exact `id` string matching a single record at `reviewedHeadSha` passes. Missing, invalid, unknown, newer-head-only, or duplicate finding IDs at the reviewed head return `{ status: 'unavailable' }`.
- **Detail binding**: Tool output, reviewer assessments, history, patch, reproducibility text, and the example GitHub comment URL are matched strictly by `findingId === finding.id`, `headSha === finding.headSha`, and `evidenceLevel === finding.evidenceLevel`. Missing, duplicate, newer-head-only, or mismatched-evidence detail records leave the detail unavailable rather than borrowing another record.
- **Line display**: When `finding.line` is absent, only the file path is rendered without a trailing colon.
- **Evidence level presentation**: All four `@ctr/core` evidence levels (`model_inferred`, `static_tool`, `test_reproduced`, `runtime_verified`) have explicit labels and reproduction status strings. `model_inferred` and `static_tool` are explicitly marked `Not reproduced` to distinguish static or advisory evidence from `test_reproduced` and `runtime_verified`.
- **Blocking display**: Uses `evidenceLevelMayBlockByDefault` from `@ctr/core`.
- **Plain-text rendering**: All dynamic text (tool output, patch, assessments, history) renders through React JSX text nodes so HTML/script markup is escaped.

## Limits

This projection covers only the offline synthetic preview route (`/dashboard-preview/finding`). It does not introduce new routes, API calls, mutations, authorization checks, or live disclosure decisions. Production disclosure of real tool output, patches, and finding history remains blocked on owner decision as noted in issue #641.
