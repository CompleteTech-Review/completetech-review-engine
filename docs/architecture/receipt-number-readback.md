# Receipt issue numbers from verified readback

`renderReceiptNumberReadbackComment` composes `projectPartialWriteReceipt` and
`renderReceiptReadyReadbackComment` so displayed issue numbers are derived from
caller-supplied readback observations rather than free-form `issueNumbers` pairs.

## Offline contract

- Each `IssueNumberObservation` must carry the exact `ReceiptBinding`
  (`repository`, `session`, `version`, `digest`) of the draft, the `issue:`
  object key, the verified remote object ID (`readbackId`), and a positive safe
  integer `number`.
- Readback projection runs first. Incomplete evidence (pending write, remaining
  entries, or unresolved readback) is rejected before any comment is rendered.
- Exact coverage is required across all verified `issue:` objects, including
  `create`, `update`, and `no_op` (reused unchanged) entries.
- Swapped or stale object IDs, stale draft versions or mismatched bindings,
  duplicate issue numbers, duplicate issue keys, extra non-issue entries such as
  labels or relationship edges, unknown issue keys, and non-positive or
  non-integer numbers are rejected before delegating to
  `renderReceiptReadyReadbackComment`.
- The existing comment format, sorted range rendering, ready-count derivation,
  and `renderVerifiedReceiptComment` / `renderReceiptReadyReadbackComment` APIs
  are unchanged.

## Scope and limits

This helper is strictly offline. It performs no GitHub reads or writes, does not
publish comments, and does not fetch live data. The caller remains responsible
for authenticating approval and proving that the supplied readback observations
and evidence were fetched from the authoritative remote state for the approved
draft.
