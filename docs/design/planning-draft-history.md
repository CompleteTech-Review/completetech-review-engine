# Planning draft history preview

`/dashboard-preview/planning` is a server-rendered, synthetic example. It defaults to
an example whose version 1 was approved and whose current version 2 is not. The
retained version links select a draft using `session` and `version` query parameters;
invalid or repeated values show an unavailable state. The other example sessions
show no approval and missing verifier evidence. Each selected draft has its own
summary, requirements with sources and statuses, assumptions, questions and recorded
verifier result. The displayed content bindings are invented fixture identifiers, not
cryptographic digests or evidence of a real approval.

The reconstructed [dashboard and planning chapter](../spec/dashboard-and-planning.md)
and [wireframe](dashboard-wireframes.html#planning) inform this limited preview. It
does not fetch session data, verify permissions, replay an interview, fetch a receipt,
download a scope document or perform approval. The authenticated API, live GitHub
thread and exact content-bound approval remain separate work. The earlier dashboard
preview already labeled its data as synthetic and rendered selection links on the
server; it did not have a planning session or show an approved draft version.
