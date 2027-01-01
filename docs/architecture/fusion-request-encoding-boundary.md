# Fusion request encoding boundary

`packages/review/test/fusion-request-encoding-boundary.test.ts` exercises the
exact 256 KiB (`262,144` byte) UTF-8 serialized request limit through
`runFusionTurnProjection` using the fusion-eligible `clean-code` and
`test-pilot` manifests with their pinned `rubricRef` values.

A synthetic seed turn captures the real constructed `FusionTurnRequest` so that
section metadata, instructions, references, multibyte UTF-8 text, quotes and
backslashes split across `sharedContext` and both member rubrics are accounted
for before padding to exact target sizes:

- `262,143` bytes (one byte below the ceiling) and `262,144` bytes (at the
  ceiling) invoke the synthetic turn once, preserve the multibyte and escaped
  content without truncation, and split reordered results and findings back to
  their owning agents in validated section order.
- `262,145` bytes (one byte above the ceiling) rejects with
  `Fusion input exceeds byte limit`, makes zero calls to the turn, and yields
  no partial projection.
- A multibyte UTF-8 case (CJK characters) verifies rejection when
  `JSON.stringify(request).length` fits below `262,144` characters but the
  UTF-8 byte length exceeds `262,144`.
- An escaped-character case (quotes and backslashes) verifies rejection when
  raw unescaped field bytes fit below `262,144` but JSON serialization pushes
  the encoded request past `262,144` bytes.

Eligibility rules, provider behavior, and the byte limit implementation itself
are unchanged. This is offline unit evidence only; it does not enforce model
token budgets, provider limits, live model execution, or persistent storage of
fused results.
