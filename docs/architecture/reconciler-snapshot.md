# Offline planning reconciler snapshot

`scripts/reconciler_snapshot.py` creates a read-only decision input from fresh
REST and GraphQL reads. The webhook identifies the repository and issue number
to refresh. Its state, body, labels, milestone and other issue fields are ignored.
The configured repository binding checks immutable repository ID and owner/name
before any reader is called. The Project binding checks ID, number and title on
every GraphQL page.

The injected REST reader accepts `(path, params)` and returns decoded GitHub
responses. The injected GraphQL reader accepts `(query, variables)` and returns
a decoded GraphQL envelope or its `data`. Every call rereads the current issue,
all blocked-by dependencies, every current blocker, and the Project item and
field inventory. REST dependencies use the normalized blocked-by endpoint
records; issues are normalized to the `ctr_plan.py` issue shape and interpret
`ctr-key` markers using its distinct-marker convention. A current body with
multiple distinct markers is ambiguous and makes the result unavailable.

Project reads follow the ProjectV2 field, item and field-value shapes in
`ctr_plan.py`. Fields and per-item values must be complete, and item pagination
must advance with a nonempty cursor until its final page. The target issue must
occur exactly once on the configured Project, with matching repository and
issue node identities. Missing pages, malformed responses, foreign identities,
ambiguous matches and reader failures return `{available: false, reason, snapshot:
null}`. An available result includes current issue and blocker state plus
normalized Project facts. `acceptance` is always `unknown`; issue closure alone
cannot establish acceptance.

The module receives readers and bindings from its caller and has no network
client, token handling or write operation. Offline fixtures prove the local
contract, including stale webhook facts, blockers changing between calls,
partial pagination, repository mismatch, marker ambiguity and no implied
acceptance. They do not qualify actual GitHub endpoint permissions, GraphQL
selections or live completeness. The reconciler owner must verify those against
a dedicated App and disposable repository/Project before claiming live
acceptance.
