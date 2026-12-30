---
'@ctr/worker': patch
---

Detach branch input and successful handler outputs through `copyOutput` so later caller or sibling mutations cannot change dependency values.
