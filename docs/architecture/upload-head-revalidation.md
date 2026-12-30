# Upload head revalidation

This document describes the optional `freshness` reader added to `registerEvidenceUploads` in `apps/api/src/evidence-upload.ts` for `POST /evidence/uploads`.

## Purpose

Admission and ingestion happen in separate steps. Between admission committing and storage completing, the installation, repository identity, tenant, review run, or head SHA can change or be revoked. When configured, the opt-in `EvidenceUploadFreshnessReader` independently resolves the current binding and compares it against the admitted state:

1. **After admission and before starting ingestion:** if the reader returns a binding that differs on `tenantId`, `installationId`, `repositoryId`, `repositoryOwnerId`, `reviewRunId`, or `headSha`, or returns `null`/`undefined`, the route rejects the request with `403 { error: 'denied' }` and never calls `runtime.ingest`. If the reader throws or returns a malformed snapshot, the route fails closed with `503 { error: 'unavailable' }` and never calls `runtime.ingest`.
2. **After ingestion completes and before returning `201`:** the same check runs again. Drift or absence returns `403 { error: 'denied' }`, and reader failure or malformed data returns `503 { error: 'unavailable' }`, suppressing the `201 { status: 'accepted' }` response.

The operation `AbortSignal` is passed to both freshness reads, so request timeouts and client disconnects propagate cancellation. In every rejection or unavailability case after admission, the consumed admission token remains spent and the caller must obtain a fresh token to retry.

## Disabled default

When `EvidenceUploadOptions.freshness` is omitted, no freshness reads are performed and the existing route behavior is unchanged.

## Offline boundary and limits

- **No atomic storage guarantee:** two reads around `runtime.ingest` narrow the stale-head window, but they cannot guarantee atomic storage across the admission, freshness read, and object-store write boundaries.
- **Retained objects are not invalidated:** if binding drift occurs during ingestion or the post-ingestion read fails, the route refuses to return `201`, but objects or metadata written by `runtime.ingest` may remain retained. This change introduces no deletion or invalidation policy.
- **No live authority or new formats:** the local tests (`apps/api/test/upload-head-revalidation.test.ts`) exercise the route with locally signed OIDC fixtures and a mutable in-memory reader only. Production still requires an authoritative current-head and revocation service (tracked with #610 and #611), and the endpoint continues to accept SARIF only.
