# Restore drill attempt selection

`selectRestoreDrillAttemptEvidence` performs a bounded offline selection before
calling `normalizeRestoreObjectiveEvidence`. Its caller supplies the authorized
drill IDs and explicitly selects an attempt identity independently for each
provided RTO or RPO objective. A measurement must match the evidence scope and
finding head; the existing normalizer also binds its recovery target and finding
fingerprint.

An unselected older attempt cannot contribute evidence. RTO and RPO can select
different attempts, and each selected attempt contributes only its selected
metric. Identical duplicate records for one drill and attempt are collapsed;
conflicting duplicates, unauthorized or missing selected attempts, and head
mismatches leave the affected objective unresolved. Attempts are indexed in a
nested map keyed by `drillId` and then `attemptId`, so identifiers containing
null characters or other delimiters remain distinct and cannot collide or
conflict across pairs. A complete snapshot is
downgraded to unknown when a selected objective is unresolved. Aborted or
otherwise incomplete attempts do not reproduce a finding, and runtime evidence
still requires a matching runtime attestation.

This is an offline selection boundary over caller-provided records. It does not
run drills, authorize a caller, authenticate imported reports, choose recovery
targets or objectives, or connect to GitHub/customer CI. The caller remains
responsible for the authorized drill list, selected identities, and provenance
of all records.
