# Admitted preview exact text boundaries

`previewAdmittedSuggestions` carries admitted file content and its unified diff into
the existing offline suggestion composer. This regression fixture puts a multibyte
character before the edited line, then checks composed and decomposed Unicode text
with and without a final newline. The fixture computes each Git blob identity from
the UTF-8 bytes using Git's `blob <byte-length>\0<bytes>` format. Two independent
canonical admission reads are supplied for each successful preview.

The supported single-line `RIGHT` edit renders a suggestion only when the expected
line is byte-for-byte equal to the validated captured line. A visually similar
composed/decomposed mismatch retains its ordinary comment without suggestion markup.
A changed blob across reads is rejected, and a range outside the provable diff remains
summary-only. The tests also assert the reviewed `commit_id` and an empty writes list.
Existing diff newline validation and replacement sanitization remain in force.

Replay locally from the repository root with:

```bash
pnpm --filter @ctr/worker test test/admitted-preview-text-boundaries.test.ts
```

The evidence is synthetic and offline. It covers the adapter and dry-run composer
with local fixtures; it does not prove that a blob belongs to a live GitHub commit,
that the reviewed head is current, or that GitHub accepts a published suggestion.
