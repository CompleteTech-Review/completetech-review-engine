---
'@ctr/core': patch
---

Redact complete installation-token shapes across bounded publication input, including
encoded units, escaped punctuation, flat formatting and real source cutoffs. Preserve
legacy shapes, unrelated prose and the existing credential assignment and literal
scalar matchers. A separately scoped conservative prepass protects complete exact
encoded scalar envelopes; missing or mixed-spelling closers redact the bounded tail.
The unresolved broad scalar-boundary candidate remains separate under #1186.
