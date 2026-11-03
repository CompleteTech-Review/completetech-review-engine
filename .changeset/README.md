# Changesets

This repository uses [Changesets](https://github.com/changesets/changesets) to
version the apps and packages and to generate release notes.

## Add a changeset to a pull request

```bash
pnpm changeset
```

Select the packages whose public behaviour changed, choose `patch`, `minor` or
`major`, and write one or two sentences describing the change for the changelog.
Commit the generated `.changeset/*.md` file with the pull request.

A pull request that does not change a versioned package (docs, CI, planning) does
not need a changeset.

## Release flow

1. A pull request with a changeset merges to `main`.
2. A release manager runs `pnpm version-packages` on a branch. It consumes the
   pending changesets, bumps the changed packages and writes their `CHANGELOG.md`.
3. Commit the bumps and changelogs, open a **chore: version packages** pull request,
   and merge it after review.
4. Tag the merged versions with `pnpm release`. Private packages are tagged but
   never published.

The `Release notes` workflow (manual `workflow_dispatch`) runs the same version step
in a read-only job and uploads the generated changelogs as an artifact. It does not
create the version pull request; automating that needs a bot identity because a
`GITHUB_TOKEN`-created pull request does not trigger required checks.

## Commands

```bash
pnpm changeset           # create a changeset interactively
pnpm changeset status    # list pending changesets and the versions they imply
pnpm version-packages    # apply pending changesets and write changelogs
pnpm release             # tag the released versions
```

The configuration lives in [`.changeset/config.json`](config.json). Private packages
are versioned and tagged (`privatePackages.version` and `.tag`) because the
deployable apps are private, but no package is published.

## Changelog format

The built-in Changesets changelog generator writes entries grouped by bump type:

```markdown
## 0.1.0

### Minor Changes

- Add the review workflow skeleton and the local development stack.
```

Release notes are generated per package and per version; a root changelog is not
maintained separately.
