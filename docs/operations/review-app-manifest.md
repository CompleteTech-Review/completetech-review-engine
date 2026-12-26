# Development review app manifest

The [review app manifest](../../packages/github-app/review-app-manifest.json) records
the development registration reported on 26 December 2026: repository metadata,
contents and pull requests read, and checks write. The webhook is disabled and no
events are subscribed because there is no public webhook address yet. Metadata
read is GitHub's baseline access; contents and pull requests read support capturing
the PR and its source, and checks write supports publishing the aggregate check.
The name, homepage and private installation setting are manifest defaults, not a
verified readback of the existing registration. No credentials or app identifiers
are stored here. A manifest is a registration input, not a mechanism that updates
an existing app; an app owner must reconcile settings separately.

The manifest grants no contents write, administration, issue, milestone or Project
write permission. In particular, the planner remains a separate app under
[ADR 0005](../adr/0005-tech-writer-delivery.md). The repository does not contain
the original §4 permission table, so exact comparison with that table is not
possible. The test pins the complete manifest, including permissions, disabled
webhook and empty events, so an added or widened grant fails CI until reviewed
and deliberately changed.

## Later capabilities

These are proposed needs, not current grants or subscriptions. The owner and
security reviewers must confirm the minimum settings and GitHub's permission-to-event
mapping before any change:

- Pull requests write may be needed to publish reviews and inline findings.
- The `pull_request` event would trigger and update reviews as PRs and their head
  commits change. `installation` and `installation_repositories` deliveries would
  inform lifecycle reconciliation and repository access changes.
- `pull_request_review` and `pull_request_review_thread` events may support feedback
  on published reviews and threads. Their exact permissions and activation depend
  on the selected feedback workflow.

A public webhook endpoint and configured secret, validated signature handling,
durable delivery and provisioning are prerequisites for enabling deliveries;
see [webhook ingress](../architecture/webhook-ingress.md) and
[installation lifecycle](../architecture/installation-lifecycle.md). These plans
do not establish a live deployment, a security approval or production access.

## Sandbox planning permission probe

The manually dispatched [CI workflow](../../.github/workflows/review-planning-permissions.yml)
uses the review App's unrestricted installation token to attempt issue creation,
milestone creation and organization Project V2 creation. It verifies the App and
installation association and reads the configured repository first. Only explicit
GitHub integration-permission refusals pass; authentication failures, rate limits,
validation errors, ambiguous GraphQL errors and successful writes fail. The offline
[test](../../scripts/review-planning-permissions.test.mjs) exercises these decisions;
it is not evidence of GitHub's live permissions.

An owner must provision a disposable sandbox organization and repository, install
and verify the development review App there, and configure the GitHub Actions
`review-permission-sandbox` environment: variables `CTR_EXPECTED_REVIEW_APP_ID`,
`CTR_REVIEW_APP_CLIENT_ID`,
`CTR_SANDBOX_INSTALLATION_ID`, and `CTR_SANDBOX_REPOSITORY` (owner/repository),
and secret `CTR_REVIEW_APP_PRIVATE_KEY`. Independently verify the numeric App ID
in the development review App registration during provisioning and set it as
`CTR_EXPECTED_REVIEW_APP_ID`; do not derive it from the supplied signing credentials
or installation. The probe checks it before minting a token. Protect the environment and its main
branch access. The Project attempt targets the repository's owning organization,
so it must also be disposable. Do not configure a production organization.

On manual dispatch, a job with no token permissions checks the exact, case-sensitive
ref. Only `refs/heads/main` can proceed to the sandbox job, which requests the
protected environment and checks out the dispatch commit. Missing configuration fails.

If a write unexpectedly succeeds, the run fails immediately and may leave an issue,
milestone or organization Project behind. An authorized sandbox administrator must
inspect and remove any probe object and investigate the grant. The probe does not
clean up using elevated credentials. A live run and its CI result remain dependent on
owner provisioning; a checked-in manifest alone cannot prove installed permissions.
