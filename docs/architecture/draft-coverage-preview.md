# Offline draft coverage preview

`previewDraftCoverage` in `packages/planner/src/draft-coverage-preview.ts` renders an offline draft excerpt showing the coverage line computed by `projectRecommendationTaskTrace`.

It binds the excerpt to the exact `version` and `digest` checked by `applyRecommendationDecisions` (via `projectRecommendationTaskTrace`). Stale or mismatched selections throw `invalid or stale selection`. Draft versions containing newlines are rejected so a second `Coverage:` line cannot be forged inside the excerpt.

The excerpt contains only the draft version, draft digest, and the single computed `coverage.summary` line. Raw answer text, requirement descriptions, recommendation texts, and assumption texts do not enter the excerpt. Assumptions are excluded from the requirement set passed to `checkPlanCoverage` by `projectRecommendationTaskTrace`, so they remain outside the coverage denominator.

The function does not accept a caller-supplied success flag and preserves the full `coverage` object (including `eligibleForApproval`, `missingRequirements`, `untracedTasks`, `invalidKeys`, `unknownReferences`, `duplicateRequirements`, `duplicateTasks`, and `duplicateReferences`) together with `acceptedRecommendationTasks`.

Prior modules already provided `checkPlanCoverage` (`packages/planner/src/plan-coverage.ts`), `applyRecommendationDecisions` (`packages/planner/src/recommendation-decisions.ts`), and `projectRecommendationTaskTrace` (`packages/planner/src/recommendation-task-trace.ts`). This module adds the offline excerpt projection without changing those modules, the package barrel, approval controls, posting, or owner decisions.

Wiring the excerpt into live draft rendering, disabling the approval box when coverage is incomplete, posting comments to GitHub, and any owner decision on approval policy (including the `needs:decision` item on #671) remain open for their owners.
