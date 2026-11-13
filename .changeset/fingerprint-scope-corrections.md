---
'@ctr/review': patch
---

Correct fingerprint scope handling for implementation signatures and named class members, and normalize literal CRLF and lone CR line endings. Previously generated v2 identities containing those literal line endings may change; supported LF identities and the v1 codec are unchanged.
