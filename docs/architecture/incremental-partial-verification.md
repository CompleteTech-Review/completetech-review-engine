# Incremental partial verification failures

The offline incremental smoke regression uses a pinned workflow document and an
immutable synthetic inventory with three specialists overlapping the changed
rename paths, one unrelated specialist, three open findings and a closed sibling.
It injects a thrown error, stale head or wrong identity at each specialist and
verifier position. The assertions record the ordered calls, ensure a failed stage
prevents finish and returns an empty verification list, then rerun the same
document and inventory with valid handlers. The successful rerun verifies each
open finding once at the requested head, omits the closed sibling and exposes no
answer from the failed attempt.

A separate no-overlap case has no specialist dispatch while still verifying all
open findings. It distinguishes changed-path specialist selection from finding
verification. These tests establish sequential offline handler behavior and
stage-level result isolation; they do not establish retry or reuse policy, live
GitHub integration, trusted inventory acquisition, durable execution, semantic
resolution or publication-time revalidation.
