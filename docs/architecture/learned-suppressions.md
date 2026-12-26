# Learned suppression decision support

The core learned-suppression primitive validates a caller-selected rejection and its
finding and review run, an explicit finite activation and expiry window, a nonempty
audit reference, and tenant, repository, agent and fingerprint scope. It returns the
audit reference only for an exact match during the half-open window, before any
revocation. All timestamps, including feedback and evaluation times, allow at most
three fractional-second digits. The caller selects the rule and window; this is not an automatic learning
policy. It rejects neutral and positive feedback. The primitive does not authenticate
callers, establish that supplied feedback or audit records exist, write any records,
or suppress published findings. Callers must establish authorization and provenance,
and persist the decision and its audit atomically before using it.

The existing suppression table already requires a finite expiry after creation and a
same-tenant audit event, and retains the record. Those constraints do not by
themselves make this primitive durable or connect it to feedback and publication.
Feedback capture and a production learning policy, durable transaction and publisher
integration remain outstanding; expiry duration and the conditions for learning need
an owner decision. The synthetic feedback replay is a separate fixed example and is
not evidence of production behavior. See [ADR 0010](../adr/0010-enforced-tenant-database-sessions.md)
for tenant transaction boundaries and [ADR 0013](../adr/0013-history-table-retention-and-purge.md)
for history retention.
