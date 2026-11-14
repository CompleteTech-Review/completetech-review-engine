---
'@ctr/core': patch
---

Redact complete stateless GitHub installation tokens from published text, including
app-qualified JWT bodies and allowed token punctuation.
Preserve complete redaction through mixed Markdown representations and clipped
input/parser prefixes.

Use the publication parser's canonical text and syntax provenance for matching,
preserving literal code and unresolved image evidence while redacting credentials
joined by removed markup. Keep long-body compaction reference labels distinct.

Preserve complete generic credential values across parser-generated removal markers,
while retaining literal code punctuation in token-like evidence.

Preserve escaped and entity-decoded punctuation as literal evidence in malformed
markup cleanup. Document and test conservative encoded credential recognition
inside code and unmatched prose representation delimiters.

Require syntax provenance for LaTeX-style href cleanup, retaining literal arguments
while still redacting credentials. Resolve ownership before deleting decoded private
markers or controls so their removal cannot synthesize href/reference-image syntax.

Preserve evidence after entirely removed credential values and redact visible JWT
suffixes whose installation anchor or partial prefix was inside a real removal.
Keep href label continuation ranges separate from their trailing owner markers.
