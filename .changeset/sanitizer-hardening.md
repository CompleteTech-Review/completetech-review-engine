---
'@ctr/core': patch
---

Close the remaining publication-sanitizer edge cases: JSON-quoted assignment keys,
long/suffixed credential names, driver-suffixed database URLs, PGP/OpenSSH/encrypted and
lowercase private-key blocks, additional bidi/word-joiner control characters, and a
surrogate-safe pre-bound slice. Add regressions for each case.
