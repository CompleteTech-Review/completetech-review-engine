# Receipt membership during projection

`projectPostedFingerprintHistory` previously checked `observations.length` on every
iteration of the capture loop while evaluating getters on each observation. A getter
on an earlier row could shorten the array, replace a later member, append a row, or
remove a conflicting duplicate before the loop reached that index.

Capture now snapshots `observations.length` once, verifies it is a nonnegative safe
integer, and copies every original dense own object member into a fresh local array
before reading any receipt fields. Individual observation fields are then read once
each from those captured members. Sparse arrays, non-object members, conflicting
duplicate IDs, and ambiguous receipts still block projection; identical duplicate
receipt IDs still collapse; summary, planned, and failed rows still add no
fingerprints.

This keeps remote pagination, summary treatment, and fingerprint encoding unchanged.
It remains an offline pure helper: it does not authorize receipt sources, establish
batch completeness, persist history, reconcile live writes, or publish comments.
