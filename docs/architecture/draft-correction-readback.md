# Offline draft correction readback

`runDraftCorrectionReadback` produces an internal, read-only correction summary across two offline verifier passes. The existing pending comment from `runDraftVerifierPass` reports only a count of moved requirements, and the next successful pass loses the moved list.

Given the first pass result and a caller-supplied revised draft, the helper snapshots declared requirement and answer fields once before validation and verifies:

- the revised draft has nonblank binding values and does not reuse the first pass version or digest;
- the revised draft requirements match the first pass revision in key set, description, source, and status;
- every requirement source refers to a supplied answer reference in the revised draft input.

Only after those checks pass does it invoke `runDraftVerifierPass` for the second pass. Vendor independence, verifier tier selection, and stale verifier reply detection remain enforced by `runDraftVerifierPass`.

The returned summary preserves the sorted union of `movedKeys` across both passes even when the second pass reports `verified`, preserves `unresolvedKeys` across both passes, and sets `status` to `pending` whenever unresolved contradictions remain or the second pass requires further revision.

The rendered comment uses only fixed text and safe requirement references matching `/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/`; non-matching references are omitted and counted instead. Descriptions, summaries, and answer texts are never interpolated.

This helper is offline and read-only. It does not assign draft versions, compute digests, post comments, issue approvals, or invoke models. The integration owner remains responsible for trusted vendor identities, digest binding, complete inputs, authorization, owner approval, and comment publication. See [draft verifier pass](draft-verifier-pass.md), [planner draft corrections](planner-draft-corrections.md), and [ADR 0005](../adr/0005-tech-writer-delivery.md).
