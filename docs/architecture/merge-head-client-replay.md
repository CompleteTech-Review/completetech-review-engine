# Merge-group check client replay

`apps/worker/test/merge-head-client.test.ts` exercises
`createMergeGroupCheckReporter` through the production `createCheckRunClient` and
an in-memory `fetch` transport. The fixture uses synthetic App credentials and
returns synthetic token and check responses; it makes no network requests.

The successful case supplies a checked `checks_requested` association and
completed PR result with distinct PR and merge-group head SHAs, equal full tree
SHAs, and matching base, effective-policy and review-input digests. It inspects
the actual outbound create and update bodies and the metadata returned by the
reporter. The three writes create the aggregate check on the group SHA, advance
it through `in_progress` and `completed`, carry the reviewed run's dashboard
details URL, and preserve the PR result's failure conclusion and output. The PR
head is never used as the check head.

The mismatch case confirms differing review-input digests reject before any
token or check request. The ambiguous completion case applies the completion
update in the fixture and then loses the transport response. A second reporter
call is refused without another request, so the potentially accepted update is
not blindly replayed.

This establishes offline client transport coverage for the reporter. It does not
establish webhook registration or dispatch, real traffic, trusted association
and evidence provenance, durable intent and reconciliation, changed-tree
publication, or behavior against GitHub. Those integration requirements remain
open.
