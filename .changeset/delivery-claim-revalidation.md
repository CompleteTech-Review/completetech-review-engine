---
'@ctr/worker': patch
---

Add an atomic delivery claim adapter that revalidates fresh evidence, records unresolved requests before submission, and preserves ambiguity after lost acknowledgments.
