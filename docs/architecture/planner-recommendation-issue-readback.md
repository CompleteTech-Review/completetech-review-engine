# Planner recommendation issue readback

`reconcileRecommendationIssueReadback` composes an exact recommendation draft and checked-ID set with the hierarchy binding, an approved issue roster, and ordered receipt evidence. The explicit binding carries the recommendation version and draft digest, a separate digest of the checked-ID set, and a separate plan version and digest. The receipt must use the plan version and digest; an unchanged draft digest cannot authorize a changed selection or stand in for the plan digest.

The helper resolves each accepted recommendation through its decided requirement and coverage task mapping to an approved task issue key. It projects the receipt evidence and includes an issue ID only after the roster entry has a matching readback. `create`, `update`, and `no_op` actions remain distinct, so previously existing issues are visible as reused and proposed issues are never counted as created. Missing requirement coverage and unresolved task readbacks are reported separately. Unticked recommendations are listed as proposed and do not enter the accepted set.

Roster order does not determine attribution: roster entries and their evidence are normalized by issue key before receipt projection, while per-object evidence order remains intact. Recommendation and task outputs follow the deterministic hierarchy binding. A changed selection, stale binding or evidence, duplicate/mismatched identity, missing approved task, or invalid hierarchy is rejected.

This is an offline reconciliation helper. Its caller must establish authority for the selected draft and approved roster, authenticate receipt evidence, and supply the plan binding. It does not authorize, post, create tasks, access GitHub, or prove remote state beyond the supplied readbacks.
