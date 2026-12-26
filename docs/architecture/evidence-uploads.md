# Actions evidence upload boundary

## Companion Action integration status (#612)

The companion Action is maintained in a separate repository and is not present
in this checkout. The customer-CI runner and adapter registry are also a separate
prerequisite. This engine cannot demonstrate an Action upload on a supported
runner or confirm that upload failures appear in its log. The Action maintainers
need to implement and test those behaviors in the companion repository once the
runner and upload contract are available.

The existing endpoint accepts raw SARIF only, not normalized records or JUnit,
coverage, or JSON reports. Engine normalizers for those other formats do not make
them uploadable through this endpoint. The API tests exercise a locally signed
SARIF upload and rejection of non-SARIF report envelopes before admission; they
do not establish a live GitHub Actions flow. Extending the authenticated upload
contract requires trusted format selection, head-bound changed lines where
needed, and trusted provenance, as well as the activation controls below.

The optional `registerEvidenceUploads` composition provides `POST /evidence/uploads`.
The normal API composition leaves it unregistered unless supplied an admission
authority and evidence runtime; direct registration without those dependencies
returns 503. This is a bounded component for
#610 and #611, not evidence of deployed permissions or a complete customer flow.

The caller sends JSON with `reviewRunId`, `artifactId` (lowercase UUIDs), and
`sarif` (canonical base64, at most 1 MiB decoded), and an Actions OIDC bearer
token. The audience must be exactly `https://completetech.review/evidence/uploads`.
The service verifies RS256 signatures using GitHub's fixed issuer and JWKS URL,
with bounded fetch, cache lifetime and concurrency. It requires a short-lived
issued-at, expiry and token ID, and limits input and request size. It does not
accept client-supplied tenant, installation, tool provenance, expiry or head.

Only `push` tokens are eligible in this initial boundary. A pull request event's
GitHub SHA normally identifies its merge commit rather than its head; rejecting
that event avoids treating the merge commit as reviewed head. GitHub documents
[OIDC claims](https://docs.github.com/en/actions/reference/security/oidc) and
[the pull request merge SHA](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request).
A push SHA alone does not prove that it is a current PR head. The admission
store must independently establish that relation and authorize the trusted run.

The server authority atomically checks the active tenant and installation, exact
repository name and immutable owner/repository IDs, approved workflow reference
and immutable workflow SHA, eligible event, Actions run identity, current review
head, and verified tool provenance. Workflow approval must exclude workflows
that execute untrusted code capable of choosing or altering the report or stealing
the token. A signed token alone proves workflow identity, not that a tool actually
ran or produced a truthful report. Approval requires a trusted provisioning and
revocation path; in particular, head changes and installation revocation must
invalidate approvals. No production authority is inferred from request fields.

Admission consumes the token ID and charges the installation quota in one shared
transaction. A consumed token stays consumed if normalization, storage, or the
response fails; retry with a fresh token. The store retains replay receipts until
token expiry and bounds admission quotas; bounded receipt storage also requires
the periodic operator cleanup described in [upload admission](upload-admission.md),
including for inactive installations. EvidenceRuntime normalizes and stores
the report using only the admitted binding and provenance. Its retention expiry is
bounded by the approval expiry and 30 days after admission. The PostgreSQL store
uses the earlier of approval expiry and 720 hours after approval creation. This
deadline stays fixed across fresh-token retries. Expired or malformed approvals
fail closed. A 201 means ingest completed. It says nothing about a review or policy outcome.
No token or report is intentionally logged.

Admission commits before storage. A revocation or head change can occur between
the two operations. Before activation, the storage and consumption paths need
a trusted current-head check and a policy for invalidating evidence across
that interval. Deployment also needs a durable admission store, lifecycle
authority, configured encrypted storage and service identity, and end-to-end
tests with real GitHub permissions. Local signed fixtures and in-memory test
ports do not establish those prerequisites.

Invalid reports return 400 and immutable artifact conflicts return 409 with fixed
responses. Invalid tokens return 401; unavailable or malformed GitHub signing keys
return 503. Admission has already consumed the token before an ingest failure.
No live authority is configured or activated by this component.

The API authenticates and takes a process-local concurrency slot before parsing a
request body. The slot covers token verification, body parsing, and ingestion;
responses, parse failures, and disconnected clients release it. An absolute
15-second deadline after authentication closes incomplete request bodies, even
when the client sends bytes intermittently. A token's expiry
and maximum age are checked again immediately before admission, because a client
can stream a body slowly. The 32-slot limit is not a substitute for proxy-level
connection, header, body-read, or request timeouts, or for the shared per-installation
quota. Trusted current-head authority and the storage race remain activation
prerequisites regardless of this resource bound.

After body parsing, a 15-second deadline covers admission and ingestion. The
route passes an abort signal to both ports and aborts it on client disconnect.
A timed-out request receives 503 and cannot later report success or start
ingestion after a late admission. Its concurrency slot remains occupied until
the underlying operation settles. Ports must honor cancellation and bound their
own work; a port that ignores cancellation can exhaust all 32 slots until it
recovers. A commit or storage write may already have completed at cancellation,
so a 503 does not imply that no durable side effect occurred.

The owned PostgreSQL integration test composes a locally signed OIDC fixture, two
admission stores, and the real evidence runtime with in-memory encrypted object
storage. It checks successful ingestion, SHA and repository mismatches, token
replay, and the shared installation quota. This test uses fixture-provisioned
approvals and does not establish current-head authority or close the storage race.
