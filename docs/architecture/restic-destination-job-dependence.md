# Restic destination job dependence (RecoveryGuard)

`reviewResticDestinationJobDependence` reuses `reviewBackupDestinationCoverage` to
identify a required host/path and opaque destination pair with exactly one
confirmed covering job. Results are grouped and sorted by host and job while
keeping paths and destinations as separate dependence records. Duplicate
inclusion paths do not create duplicate witnesses, and jobs with the same name
on different hosts remain independent.

Two or more confirmed covering jobs mean the source/destination pair is not
uniquely dependent on an individual job, so no dependence record is emitted.
A single confirmed job is called a proven unique witness only when the inventory
is complete and relevant alternatives are resolved. Incomplete inventory,
unknown-status alternatives, unresolved exclusion patterns, conflicting job
identity, and matching jobs without destination metadata are retained as
uncertainty reasons. Disabled and fully excluded alternatives are resolved
non-covering observations and do not make a confirmed witness uncertain.

The evaluation corpus has seeded and clean cases with independently labeled
host, source path, job, and destination identities. Its test scores local
precision and recall and reports uncertainty counts separately. These local
scores are regression evidence for the fixture only; external evaluation floors
remain open for the harness and owner to establish.

All outputs are `model_inferred` configuration evidence. No replication count
or redundancy policy is inferred, no backup is run or inspected, and no claim
about snapshot integrity, recoverability, or restore success is made.
