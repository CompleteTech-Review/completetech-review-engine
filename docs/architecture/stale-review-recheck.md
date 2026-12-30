# Stale review revalidation

`recheckStaleReviewDismissals` takes a previously authorized installation, repository,
pull request, app bot and expected head binding, the review IDs selected by an earlier
`planStaleReviewDismissals` call, and a supplied reader. The reader must return a
complete inventory for that exact scope. A changed observed head returns `replan` with
`head_changed`; a scope mismatch, incomplete inventory, read failure or invalid/ambiguous
review list returns `replan` with `uncertain_inventory`.

For a complete matching observation, revalidation invokes the existing stale review
planner with only the previously selected IDs as publication receipts. It therefore
returns only selected reviews that still belong to the app bot, remain APPROVED or
CHANGES_REQUESTED, and are on a different commit from the expected head. A newly
appearing verdict cannot enter the result. A review that disappeared, changed author,
was dismissed, or became current-head is excluded. Rechecking has no write side effects;
repeating the same read yields the same candidates.

The authorized binding and reader are supplied by a future trusted caller. This offline
function does not authenticate that binding, fetch GitHub data, prove inventory
completeness, or dismiss reviews. A `ready` result is only a point-in-time candidate
list. Rechecking cannot guarantee atomicity with a future dismissal write: the head or
review state may change after the read and before that write. A live publisher must
revalidate at its write boundary and reconcile failures and races. This work does not
establish end-to-end dismissal on push or the parent issue's outcome that old reviews
never mislead after a new push.
