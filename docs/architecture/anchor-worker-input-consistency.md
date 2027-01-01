# Anchor worker input consistency

`extractAnchors` validates caller-supplied files and anchor specifications,
computes per-file LF line counts, and dispatches those inputs to the local
anchor worker. Previously it read caller objects in separate validation and
mapping passes, so getters, mutable objects, sparse arrays, or custom iterators
could present different values to validation, line counting, and worker
dispatch.

`captureAnchorFiles` and `captureAnchorSpecs` now capture dense, bounded arrays
once before worker admission:

- Array length is read once and checked against existing bounds (`100` files,
  `10000` specs) without invoking `Symbol.iterator`.
- Each index is checked with `Object.hasOwn` so sparse holes are rejected as
  `INVALID_INPUT`.
- File `path` and `content` and specification `file`, `rule`, `line`, `column`,
  and `discriminator` fields are read once into plain objects, preserving
  optional fields on specifications and keeping byte-size and duplicate-path
  checks on the captured values.
- Unreadable entries (including throwing getters or proxies) are converted into
  content-free `FingerprintAnchorError('INVALID_INPUT')` errors without leaking
  caller values or exception messages.

The public `validateAnchorFiles` helper delegates to `captureAnchorFiles`.
`extractAnchors` uses the captured arrays for line counts, `workerData`, and
response length and line-bound checks. Rejected inputs fail before incrementing
admission count, leaving full worker capacity available. The AST codec, worker
limits, timeout/heap enforcement, and matching policy are unchanged.
