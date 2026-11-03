---
'@ctr/core': patch
'@ctr/review': patch
---

Use one shared severity rank table for blocking, policy tightening and the publisher's
display threshold, and order equal-ranked findings by Unicode code point instead of the
host locale. Harden the cross-tenant override test with a fully valid other-tenant row.
