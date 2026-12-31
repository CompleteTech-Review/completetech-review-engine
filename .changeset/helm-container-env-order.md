---
'@ctr/evidence': patch
---

Add an offline bounded Helm container environment variable ordering check that detects literal `$(NAME)` expansions moved before their explicitly declared source in ordinary or init containers, distinguishes escaped dollar signs, multiple uses and previously unresolved expressions, reports uncertainty limitations without copying values, and documents the supported expansion subset.
