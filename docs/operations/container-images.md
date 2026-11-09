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

Pull requests build all three images without pushing. A push to `main` (or a manual
`workflow_dispatch`) pushes them with two tags:

- `sha-<full commit SHA>` — immutable provenance for that commit;
- `main` — the current main build.

The job records the pushed manifest digest in its summary and in a per-image
`digest-<image>` artifact. Use the digest, not the moving `main` tag, when deploying.

## SBOM and provenance

On a push, BuildKit is asked for:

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

Deployments should reference a digest. To roll back, redeploy the previous digest;
to remove a bad build, delete that package version by digest in the organization's
package settings. The moving `main` tag may be retagged by the next main build, so it
is not a rollback target.
