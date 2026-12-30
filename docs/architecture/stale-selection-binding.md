# Stale review selection binding

`recheckStaleReviewDismissals` captures and validates the primitive installation,
repository, pull request, app bot and expected head fields before starting its
asynchronous inventory read. It passes the reader a separate binding object and uses
the captured values for scope checks, head comparison and stale review planning. The
selected review IDs are also copied into a set before the read. Mutations by the caller
or reader therefore cannot widen or substitute the scope authorized for that recheck.

A changed observed head still returns `replan` with `head_changed`. Incomplete or
misbound inventory, including a substituted repository or app bot, returns
`uncertain_inventory` without eligible IDs. Only the originally selected IDs can be
returned, and only when the observed review still meets the existing planner's stale
verdict rules.

This is offline revalidation only. It does not authenticate the original binding, read
GitHub, prove that the reader returned a complete inventory, or perform dismissal. A
live publisher must enforce the binding and revalidate at its write boundary. Actual
dismissal, review event policy and GitHub transport remain outside this change.
