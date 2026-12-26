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
