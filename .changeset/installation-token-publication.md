---
'@ctr/core': patch
---

Redact complete installation-token shapes across bounded publication input, including
encoded units, escaped punctuation, flat formatting, underscore-adjacent prefixes and
real source cutoffs and the end of input. Retain adjacent token tails across the
trimmed closing padding of enclosing code spans while preserving earlier code and
actual separators, including short retained prefixes when a proven source cut removes
or splits their padded enclosing closer. Legacy shapes, unrelated prose and the
existing credential assignment and literal scalar matchers are not modified; a
60,000-call differential probe of input without a `ghs_` sequence found no output
change. Encoded scalar envelopes
(#1203) and the broad scalar-boundary candidate (#1186) remain separate.
