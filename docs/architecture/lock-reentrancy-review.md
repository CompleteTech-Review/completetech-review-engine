# RaceWatch repeated lock acquisition review

`findRepeatedLockAcquisitions` consumes caller-normalized execution paths. Each path
has a caller-defined context and path identity, ordered numbered segments, and
source-located lock operations. Lock IDs identify instances; display names are not
used. Branches must be submitted as separate paths, and active acquisitions are
tracked independently for each path and context.

A finding requires a known-ownership blocking acquisition of a lock explicitly
marked non-reentrant while that same lock is already active. The finding retains
the first and second acquisition locations. A known release clears that lock from
the active set, allowing a later reacquisition. A try-lock requires an explicit
acquired result: unsuccessful attempts do not add ownership, while successful
attempts do. Reentrant acquisitions and different lock IDs do not trigger a
finding.

Unknown ownership or reentrancy, unmatched releases, incomplete paths, missing
segment numbers and unsupported operations make the affected path inconclusive.
Malformed shapes and inputs above the limits are rejected. Limits are 200 paths,
256 segments per path, 2,000 operations per path, 256 characters per identity and
1,024 characters per source path. The analysis processes caller-supplied records
only; it does not parse or execute source code.

Every result and finding stays at `model_inferred`. A reported second blocking
acquisition is a possible self-deadlock signal from normalized evidence, not a
reproduced deadlock, detector execution or test execution. This module does not
raise the RaceWatch evidence ceiling or make a merge decision.
