---
'@ctr/review': patch
---

Add a fail-closed whole-body review length guard. The dry-run composer throws
`ReviewBodyTooLargeError` when the composed review/check body exceeds the 65,535-character
publication bound, with a 400-finding regression test.
