# Tech Writer planner permissions rationale

**Internal draft for the Marketplace documentation maintainer.** This records the
proposed rationale for [#734](https://github.com/CompleteTech-Review/completetech-review-engine/issues/734).
Listing content remains blocked on [#726](https://github.com/CompleteTech-Review/completetech-review-engine/issues/726),
which depends on the privacy notice in [#715](https://github.com/CompleteTech-Review/completetech-review-engine/issues/715).

## Proposed write permissions

- **Repository Issues — read and write.** The planner would use this permission
  to turn an approved plan into issues, labels and milestones in the target
  repository. The checked-in comment client requests Issues write and Metadata
  read on a repository-scoped installation token and uses Issues write to post
  planner command replies. [Planner comment client](../../packages/github-app/src/planner-client.ts) ·
  [GitHub's repository Issues permission reference](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps#repository-permissions-for-issues)
- **Organization Projects — read and write.** For an organization-owned GitHub
  Project, the planner would use this permission to add issues from the approved
  plan to the Project and set planning fields on those items. GitHub documents
  organization Projects as a separate permission scope. [ADR 0005 — Tech Writer delivery](../adr/0005-tech-writer-delivery.md) ·
  [GitHub's organization Projects guidance](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/automating-projects-using-actions)

## Security guidance

Tech Writer and code review use separate GitHub Apps. Under CTR-REQ-034, the
review App has no issue, milestone or Project write permission. The planning
contract requires a current repository write-access check and approval of the
exact draft version before the planner writes plan objects. The planner then reads
back every object it creates. [Replacement engineering contract](../spec/replacement-contract-v1.md) ·
[GitHub App security and least-privilege guidance](https://docs.github.com/en/apps/creating-github-apps/about-creating-github-apps/best-practices-for-creating-a-github-app)

The checked-in planner command supports dry-run previews and posts command
replies. Creating plan objects remains future work. The proposed permission
scopes above describe the intended workflow. [Planner comment runtime](../architecture/planner-comment-runtime.md)

Before using this rationale in a listing, the Marketplace documentation maintainer
needs the GitHub App owner to confirm the exact production grants against the
reviewed planner manifest and registration evidence. The manifest and
production registration are tracked in
[#757](https://github.com/CompleteTech-Review/completetech-review-engine/issues/757)
and [#858](https://github.com/CompleteTech-Review/completetech-review-engine/issues/858).

## Development registration and future scope

The separate development planner App was registered on 26 December 2026 with
Metadata read and Issues write. Its recorded configuration is
[`planner-app.manifest.json`](../../packages/github-app/planner-app.manifest.json):
no Contents write, pull request review or Checks permission, no subscribed events,
and its webhook is inactive because there is no public address. The file captures
these security-relevant manifest fields; it is not a complete App creation payload
and does not contain registration identifiers or credentials. The local test pins
its whole contents, so a permission addition or widening requires an explicit test
and security review change.

For later planning, Issues write supports issue, label and milestone work and
Organization Projects write is proposed for Project items and fields, as described
above. Metadata read supports repository identification. The issue calls for the
`issues` and `issue_comment` events for planning activity and commands;
`installation`, `installation_repositories`, `installation_target`, `repository`
and `github_app_authorization` are planned for installation, repository and authorization
lifecycle handling. These events are not enabled now. Enabling them requires a public
webhook endpoint and review of its handling and required grants. The repository does
not contain the original §4 planner permission table, so its exact intended scope
cannot be verified here. The App owner and security reviewers must establish and
approve the production permission and event set before changing the registration.
