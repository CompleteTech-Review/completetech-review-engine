# Offline suggestion splice oracle

`packages/review/test/suggestion-splice-oracle.test.ts` exercises the actual review dry-run
publisher for one candidate at a time. Each reviewed snapshot includes a matching blob hash,
head, diff and finding range. The test extracts the emitted suggestion fence and its `RIGHT`
coordinates, then applies the replacement to the original UTF-8 bytes with a separate
byte-offset splice. It compares the resulting bytes with the independently expected splice
and parses the complete result as strict JSON or TypeScript.

The passing cases cover final-line expansion, replacing the first and last eligible lines,
whole-line deletion, and multiline replacement, with and without a final newline. Both JSON
and TypeScript fixtures have multibyte text before the selected range. Stale blob and head
snapshots route the finding to the summary; expected-text mismatch and malformed surrounding
JSON retain an ordinary inline comment without suggestion markup. Every case asserts that
the dry run has no writes.

This establishes offline behavior for these synthetic, single-candidate snapshots and the
coordinates the composer emits. It does not prove that a caller-supplied snapshot belongs to
the reviewed commit, that GitHub applies the fence exactly as the oracle models, or that a
live publisher rechecks head and authorization before writing. Those live integration and
platform behaviors remain unverified; end-to-end applicability is still open for #396.
