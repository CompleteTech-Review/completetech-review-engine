# Merge reuse preflight snapshot

`createMergeGroupReuseCoordinator` parses the delivery, completed source and complete comparison once at entry. Association checks, dependency planning, tree and input equivalence decisions, and reuse publication all use those parsed copies. This keeps change rows, agent path lists, head and tree IDs, input digests and delivery identity consistent if caller-owned objects have getters or change while coordination proceeds. Invalid or mismatched associations return `rejected` before any check writer call.

Offline tests exercise changing comparison and delivery identities, a changing policy digest on the source, a valid changed dependency that selects only its overlapping agent, and an unchanged tree that publishes once. The existing `full`, `unresolved` and `write_uncertain` outcomes remain in place.

The snapshot only guarantees consistency within this call. It does not authenticate GitHub deliveries, establish source or comparison provenance, verify digest completeness, provide durable publication coordination, or prove live GitHub behavior. The trusted caller must establish those facts and retain the existing authorization and reconciliation responsibilities.
