# Workflow diagnostic locations

Workflow validation paths are resolved against the exact JSON source with
`jsonc-parser`. Array segments must be canonical decimal indices; object keys are
matched after JSON escape decoding. The editor and builder share the same
duplicate-property rejection, so neither relies on `JSON.parse`'s last-property
behavior for ambiguous documents.

Each diagnostic has a button that focuses the JSON textarea and selects its
source range when every path segment resolves uniquely. Missing nodes, malformed
documents, and ambiguous paths select the whole document instead, with a label
that explains the fallback. Offsets are JavaScript string offsets, matching the
textarea selection API even when earlier text contains multibyte characters.

Editing the source clears current validation state. Builder reordering remounts
the editor, and validation generations plus the captured source prevent late
responses from attaching diagnostics to newer text. Session checks and the
existing validation endpoint contract are unchanged; this feature performs no
activation and introduces no API.
