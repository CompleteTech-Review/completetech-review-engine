# Context evidence consumption in shared PR context

`consumeSharedPrContext` in `packages/review/src/shared-pr-context-consumer.ts`
now accepts an optional sixth positional parameter,
`evidenceSource?: TrustedContextEvidenceSource`.

## Behavior

- **Positional compatibility:** Callers passing three, four, or five arguments
  keep their existing signatures and types, including downstream references to
  `Parameters<typeof consumeSharedPrContext>[4]`.
- **Creation-only loading:** After admitted capture authorization succeeds, the
  consumer calls `loadContextEvidenceSection` inside the
  `resolveSharedPrContextArtifact` creation callback alongside the optional
  `requirementsLoader`. Both receive a frozen
  `{ tenantId, runId, snapshotId, headSha }` binding and the caller's
  `AbortSignal`.
- **Default unknown representation:** When `evidenceSource` is omitted,
  `loadContextEvidenceSection` returns the v1 `unknown` section with no items,
  source ID, or source digest. An empty item list is encoded as `complete` only
  when the source explicitly reports `status: 'complete'` with a valid source ID
  and SHA-256 digest.
- **No partial commit on failure:** Incorrect bindings, malformed sections or
  items, cancellation, and excess encoded bytes (`budget_exceeded`) reject
  inside artifact creation before repository commit, leaving the run key
  absent for retry.
- **Immutable replay:** Different evidence changes the initial encoded bytes and
  SHA-256 digest. Once committed, replay still reauthorizes the admitted capture
  and returns the stored artifact without invoking `evidenceSource` again.

## Offline boundary

This change only wires the existing `loadContextEvidenceSection` adapter into
`consumeSharedPrContext`. It does not select or authorize a production evidence
source, change worker configuration, modify the v1 codec, or verify live
specialist consumption. Full #343 remains open pending owner-selected
run-bound sources and live integration verification.
