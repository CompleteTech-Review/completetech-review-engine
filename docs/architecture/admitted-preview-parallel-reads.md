# Admitted preview parallel reads

Offline regression test verifying that concurrent `previewAdmittedSuggestions` calls for
the same pull request across two runs remain isolated when sharing a single deferred
`AdmittedCaptureReader` and composing through the real dry-run `composeConsolidatedReview`
path (`CTR-E10-F03-T02`, #396).

## Test suite

[admitted-preview-parallel-reads.test.ts](../../apps/worker/test/admitted-preview-parallel-reads.test.ts)
launches two previews concurrently for `acme/repo#17` under distinct run IDs (`alpha` and
`beta`). Both captures have similar four-line added JavaScript patches at `src/pricing.js`,
but distinct head SHAs, reviewed lines (`2` vs `4`), expected lines, and valid replacement
text.

## Verified cases

- **Reverse-order second reads:** Both first reads resolve, both second reads start, and
  `beta`'s second read resolves before `alpha`'s. Each payload independently matches its
  own `commit_id`, `path`, `line`, `side: 'RIGHT'`, finding title, and suggestion block,
  with no sibling identifiers or text in either payload and empty `writes`.
- **Authorization revoked on reread:** `alpha`'s second read rejects while `beta`'s second
  read is pending. Only `alpha` fails; `beta` finishes with its own right-side payload,
  no sibling content, and empty `writes`.
- **Request cancelled between reads:** `alpha`'s `AbortSignal` aborts between its first
  and second read. Only `alpha` fails (after one read); `beta` completes both reads and
  returns its own right-side payload, no sibling content, and empty `writes`.

Every case checks the exact `{ tenantId, runId, expectedHeadSha }` reader keys for each
read and asserts that `reader.close` is not called.

## Rerun

From the repository root with built workspace dependencies:

```bash
pnpm --filter @ctr/worker test -- test/admitted-preview-parallel-reads.test.ts
```

## Scope and limits

This test covers offline dry-run preview composition only. It excludes worker activation,
persistent storage, new suggestion syntax support, live head rechecks, and GitHub writes.
Authoritative commit membership and live publication remain open under
[suggestion-boundary.md](suggestion-boundary.md) and #396.
