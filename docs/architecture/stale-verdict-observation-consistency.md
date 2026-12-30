# Stale verdict observation consistency

The planner copies each observed review's ID, author, commit and state once, then
validates duplicates and applies the stale verdict rules to those captured values.
This prevents a changing property from validating one review ID and selecting a
different one. Duplicate captured IDs invalidate the complete plan.

Fresh rechecks likewise capture the observed scope, completeness, head and review
list once. They compare and plan against those same values. If a fresh inventory
property cannot be read, the result is `uncertain_inventory` with no candidates;
a valid changed head returns `head_changed`. Current-head reviews remain excluded,
and stale eligible verdicts preserve the observed order.

This remains an offline, read-only candidate check. It does not fetch GitHub data,
prove inventory completeness, authenticate the reader or binding, or dismiss reviews.
A publisher must revalidate at its write boundary.
