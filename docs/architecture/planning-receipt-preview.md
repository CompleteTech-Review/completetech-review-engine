# Planning receipt preview

The planning draft history includes fictional, local receipt evidence for the
read-only preview. A completed receipt displays recorded object and ready counts
and its example view link only when its session ID, draft version and content
binding exactly match the selected draft, and that same version and binding are
approved by the session fixture. An older receipt cannot attach to a newer draft.

Missing evidence is labelled unavailable. A receipt for another session or
version is labelled conflicting; a binding mismatch is labelled stale. Partial
progress has its own status and never appears as a successful receipt or exposes
counts or a link. Repeated session or version query parameters do not select the
first value, so they cannot disclose receipt details. The existing interview
navigation remains available for a single session selection.

All records and destinations are fictional local examples. This preview is
server-rendered from in-file fixtures and has no network access, persistence,
write controls, real project data, authorization proof or production receipt.
The focused component coverage is in
[`planning-receipt-preview.test.tsx`](../../apps/web/test/planning-receipt-preview.test.tsx)
and [`planning-draft-history.test.tsx`](../../apps/web/test/planning-draft-history.test.tsx).
