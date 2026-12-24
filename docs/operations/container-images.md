# Container images

<!-- ctr-key: CTR-E02-F06-T02 -->

The API, worker and web app are built as multi-stage container images by
[`.github/workflows/images.yml`](../../.github/workflows/images.yml).

## Images

| Image                                    | Dockerfile               | Runtime                                  |
| ---------------------------------------- | ------------------------ | ---------------------------------------- |
| `ghcr.io/completetech-review/ctr-api`    | `apps/api/Dockerfile`    | Node 24, Fastify on port 3000            |
| `ghcr.io/completetech-review/ctr-worker` | `apps/worker/Dockerfile` | Node 24, Temporal worker                 |
| `ghcr.io/completetech-review/ctr-web`    | `apps/web/Dockerfile`    | Node 24, Next.js standalone on port 3001 |

Matching pushes to `main` and manual runs build all three images for validation
and run the packaged API smoke test. Publication runs only after that build succeeds,
on a manual `workflow_dispatch` for `main` with the boolean `publish` input set to
`true`. A prerequisite job with no token permissions checks the event, exact ref,
protection flag and opt-in using case-sensitive shell comparisons. Case variants such
as `MAIN` cannot authorize a publish. The input defaults to `false`; ordinary merges and default manual runs cannot
publish images or attestations. Dispatches for another branch remain build-only even
when `publish` is selected.

After obtaining release authorization, a maintainer can select **Run workflow**, choose
`main`, and enable **publish**, or run:

```bash
gh workflow run images.yml --repo CompleteTech-Review/completetech-review-engine --ref main -F publish=true
```

This command publishes real artifacts. Do not run it during a nonpublishing campaign.
An explicitly authorized publish pushes two tags:

- `sha-<full commit SHA>` — immutable provenance for that commit, present only for commits
  whose publish ran. A publish that was still queued when a newer run for main arrived can be
  superseded by that newer run, so that commit gets no `sha-` tag and no attestation. A
  running publish is never cancelled;
- `main` — the current main build.

The job records the pushed manifest digest in its summary and in a per-image
`digest-<image>` artifact. Use the digest, not the moving `main` tag, when deploying.

GitHub Actions keeps Docker's `.dockerbuild` records for 14 days so you can
inspect recent builds. Published digest artifacts and workflow logs keep the
repository's default retention period.

## Node base image updates

The three Dockerfiles share one pinned base, `node:24.22.3-bookworm-slim@sha256:…`. Dependabot
(`.github/dependabot.yml`) may propose a newer Node 24 patch or minor release of that base. It
ignores major upgrades. Dependabot groups a base update by dependency name across the three
Dockerfile directories, so one pull request changes all three Dockerfiles to the same base.

`.node-version` (read by CI and the release workflow), `.nvmrc`, and the `node@24.22.3` pins in
`paseo.json` are not managed by Dependabot. After a base PR changes the Node version, a
maintainer must bump these pins as a companion change, in the same PR or a follow-up. Until
then the image and the toolchain run different Node versions. PR #1037 updates these
companion pins with the base image so native checks and container builds use Node
24.22.3 together.

Node 24.22.3 is the [2026-11-11 security release](https://nodejs.org/en/blog/release/v24.22.3).
It supersedes the originally proposed 24.22.2 update and includes HTTP/2 and TLS fixes.

## SBOM and provenance

On an explicitly authorized publish, BuildKit is asked for:

- `provenance: mode=max` — SLSA build provenance describing the build;
- `sbom: true` — an SPDX SBOM attached to the image manifest.

Inspect them with:

```bash
docker buildx imagetools inspect ghcr.io/completetech-review/ctr-api@<digest>
docker buildx imagetools inspect --format '{{json .Provenance}}' ghcr.io/completetech-review/ctr-api@<digest>
docker buildx imagetools inspect --format '{{json .SBOM}}' ghcr.io/completetech-review/ctr-api@<digest>
```

Pushed images carry a GitHub artifact attestation of the build provenance. The publish job
verifies it, and [image-verification.md](image-verification.md) gives the command to verify
an image by hand, with the signer workflow, source ref and source commit pinned.

## Running locally

```bash
docker run --env-file .env -p 3000:3000 ghcr.io/completetech-review/ctr-api:sha-<sha>
docker run --env-file .env -p 3001:3001 ghcr.io/completetech-review/ctr-web:sha-<sha>
docker run --env-file .env ghcr.io/completetech-review/ctr-worker:sha-<sha>
```

The worker needs `TEMPORAL_ADDRESS`; the API accepts the same configuration as the
native process. Images run as the unprivileged `node` user and contain production
dependencies only (`pnpm deploy --prod`).

## Registry access

The GHCR packages are private. A deployer needs a token with `read:packages` to pull
them. Publishing uses the workflow's `GITHUB_TOKEN` with `packages: write`; no
long-lived registry credential is stored.

## Rollback

Keep the manual opt-in guard when reverting an unrelated image change. Reverting the
guard itself would restore automatic publication and requires explicit authorization.

Deployments should reference a digest. To roll back, redeploy the previous digest;
to remove a bad build, delete that package version by digest in the organization's
package settings. The moving `main` tag may be retagged by the next main build, so it
is not a rollback target.
