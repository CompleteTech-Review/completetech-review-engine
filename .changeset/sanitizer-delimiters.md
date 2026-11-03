---
'@ctr/core': patch
---

Close the remaining publication-sanitizer delimiter and nested-value cases: preserve
separate assignments after quoted values, redact nested object/array values after
credential keys, consume malformed quoted-key suffixes, strip index-less internal markers,
preserve enclosing quotes, and cover the 500-character name and PUA boundaries.
