# Releases and versioning

<!-- ctr-key: CTR-E02-F06-T01 -->

Every app and package is versioned independently with
[Changesets](https://github.com/changesets/changesets). A change that alters a
package's behaviour includes a changeset. The Changesets workflow opens a version
pull request with the version bumps and changelogs for the affected packages.

## Pull requests

```bash
pnpm changeset
```

Pick the changed packages and the semver bump, write a user-facing sentence, and
commit the generated `.changeset/*.md` file. Docs, CI and planning-only changes do not
need a changeset.

## Version pull request

After a changeset merges to `main`, the **Changesets** workflow uses a dedicated
bot identity to open or update a **chore: version packages** pull request. It runs
`pnpm version-packages`, which consumes the pending changesets, bumps package
versions and updates their changelogs. Review and merge the pull request under the
normal protection rules. On every main push the workflow reconciles missing package
version tags, including when changesets are pending. It walks first-parent main
history and tags each new package name and version pair at its first valid commit
after the release automation baseline. Recovery remembers every pair it has seen
since the baseline, including across directory moves and removals. It requires
valid JSON manifests with SemVer versions and warns about invalid historical
manifests before skipping them. An invalid manifest on current `main` stops
recovery. Only the recovery script creates and pushes tags, even when no
changesets remain. It leaves existing tags in place and skips versions present
at the baseline, including after a rollback.
The packages are private and are not published to npm.

A repository owner must provision a dedicated bot fine-grained PAT or GitHub App
installation token with repository contents:write and pull-requests:write, and store
it as the Actions secret `RELEASE_BOT_TOKEN`. A GitHub App installation token expires,
so the owner must arrange its renewal in the secret if using that option. The bot
must be allowed to create and update pull requests and push the Changesets branch and
tags under the repository rules. Never commit the token. A missing or expired secret
makes the workflow fail. After restoring it, manually run **Changesets** with `main`
selected. The workflow retains pending runs in its queue and checks each run's
commit against current `main` before updating the version pull request.
The bot token is used for the PR so its pull_request event can start the required
CI, CodeQL, Workflow lint and Database migrations checks. The owner must verify
those checks and the resulting tags in GitHub after provisioning the identity.

The **Release notes** workflow remains a manual, read-only preview: it runs the
version step, writes changelogs to the job summary and uploads `release-notes.md`.

### Manual fallback and tag recovery

Use the existing version pull request if the bot has already opened one. If
automation is unavailable and there is no open version pull request, a release
manager can prepare the `changeset-release/main` branch in this repository from current
`main`, run `pnpm version-packages`, and commit and push the generated changes to
that branch. Open the pull request from `changeset-release/main` into `main` for
normal review. If changesets are still pending when automation resumes, the bot
regenerates the version changes from current `main` and updates that branch and
the same pull request.

To recover missing tags after a version pull request merges, run
`python3 scripts/reconcile_release_tags.py` with permission to push tags. The
script fetches `origin/main` and recovers versions from its first-parent history
regardless of the checked-out branch. Avoid `pnpm release` for recovery because
it can tag a restored baseline version at the rollback commit.

## Versioning rules

- `patch` for compatible fixes that change behaviour.
- `minor` for new capabilities.
- `major` for breaking API or configuration changes.
- Internal dependency bumps use `patch` (`updateInternalDependencies`).
- Apps are private but versioned and tagged, so a deployable can be identified by
  version and commit.

## Commands

```bash
pnpm changeset           # create a changeset
pnpm changeset status    # show pending changesets and implied versions
pnpm version-packages    # apply pending changesets and write changelogs
python3 scripts/reconcile_release_tags.py  # push missing version tags from main
```

The configuration is [`.changeset/config.json`](../.changeset/config.json); the
writer's guide is [`.changeset/README.md`](../.changeset/README.md).

## Companion GitHub Action

For dry-run examples across five ecosystems, see the [Action guide](action/README.md).

The [companion Action](https://github.com/CompleteTech-Review/completetech-review-action)
has its own release history. Engine package commands do not publish it. The owner
must decide licensing and publication and provide repository access and authorized
signer identity and verification material. Publishing and promotion are the
owner's responsibility. A reviewed release script is still missing and needs a
follow-up; this document does not provide a publishing procedure.

Before a release, the owner must verify that the exact commit was merged through
review and branch protection, its checks passed, and its checked-in `dist/` matches
the reviewed source. Compare the Action contract with the applicable verified
stable release: input names and defaults, output names and meanings, and workflow
permissions. For the initial release, the [accepted Action manifest](https://github.com/CompleteTech-Review/completetech-review-action/blob/022450e355b1c3f33ba0f56c5d283c0cc0f5b7a6/action.yml)
is the baseline; its defaults are `dry-run: 'true'`, `tools: 'none'`, and
`evidence-tiers: '0'`. Select a valid exact `v<semver>` version: patch for
compatible fixes, minor for compatible additions, and a new major for breaking
changes. Exact version tags must remain immutable.

Check that the exact tag is absent on the remote before preparing it. If the exact
tag already exists, stop and investigate; never replace it. Create an annotated tag
signed by an authorized release signer for the reviewed commit. Verify the signed
tag before publication: check its signature against independently trusted signer
material, the signer's authorization, and its target commit. Create the remote exact
tag only if it is still absent, using an atomic create-only operation; if creation is
rejected or the state is uncertain, stop and investigate without replacing the tag.
After publication, verify its signature against independently trusted signer material,
its authorization and its target commit, and verify the published release refers
to that exact tag with the correct stable or prerelease status. Check the intended
Latest release against the verified release history. Stop and investigate if any
required evidence or state is missing, ambiguous, or inconsistent.

Only the latest compatible stable `1.x` release may advance `v1`. Before promotion,
verify the current `v1` target and its release, compare the candidate contract with
that target, and establish that the candidate has higher semantic version
precedence. For initial promotion, use the applicable verified stable release
history or the accepted manifest when there is no prior stable release. Prereleases,
breaking changes and older releases must not move `v1`. Retain the verified remote
ref value (the tag object ID if annotated, otherwise the commit ID). Move `v1` only
if its remote value is still the value verified before promotion, using an atomic
conditional update with that verified value as the expected old value. If the remote
value has changed or the update is rejected, stop and re-evaluate the release history,
compatibility and candidate before trying again. For initial creation, create the ref
only if `v1` is still absent using an atomic create-only operation; if it is present
or creation is rejected, stop and re-evaluate. After promotion, verify
that `v1` and the signed exact tag resolve to the reviewed commit. Workflows that
need reproducible runs can pin the verified full commit SHA.

Record the release URL, exact tag, status, signer verification and commit SHA in
the [release tracking issue](https://github.com/CompleteTech-Review/completetech-review-engine/issues/608).
For promotion, record the verified current target and, when independently
confirmed, the prior target and compatibility evidence. Initial creation is not a
movement between releases. Keep the issue open until evidence demonstrates a
signed release and a compatible `v1` movement between distinct verified stable
`1.x` release commits. No live release or promotion is demonstrated here; these
steps require the owner's decisions, repository access and an authorized signer.
