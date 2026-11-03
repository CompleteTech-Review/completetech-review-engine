# Releases and versioning

<!-- ctr-key: CTR-E02-F06-T01 -->

Every app and package is versioned independently with
[Changesets](https://github.com/changesets/changesets). A change that alters a
package's behaviour includes a changeset; the Release workflow turns changesets into
a reviewed version pull request and writes a `CHANGELOG.md` for each package.

## Pull requests

```bash
pnpm changeset
```

Pick the changed packages and the semver bump, write a user-facing sentence, and
commit the generated `.changeset/*.md` file. Docs, CI and planning-only changes do not
need a changeset.

## Version pull request

After a changeset merges to `main`, a release manager runs `pnpm version-packages` on
a branch. The command consumes the pending changesets, bumps each changed package's
`version`, writes a `CHANGELOG.md` entry per package, and removes the consumed
changeset files. Commit those changes and open a **chore: version packages** pull
request. Review the bumps and notes like any other pull request. After merge, tag the
versions with `pnpm release`. The packages are private, so nothing is published to
the public npm registry.

The **Release notes** workflow (manual `workflow_dispatch`) runs the same version
step in a read-only job, writes the changelogs to the job summary, and uploads
`release-notes.md`. It cannot open the version pull request itself, because a pull
request created with `GITHUB_TOKEN` does not trigger the required checks; automating
that step needs a dedicated bot identity (follow-up).

`pnpm release` was verified on a throwaway version bump: it created the five
`@ctr/*@0.1.0` git tags and did not publish the private packages to npm.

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
pnpm version-packages    # apply changesets (the Release workflow does this)
pnpm release             # tag versions (the Release workflow does this)
```

The configuration is [`.changeset/config.json`](../.changeset/config.json); the
writer's guide is [`.changeset/README.md`](../.changeset/README.md).
