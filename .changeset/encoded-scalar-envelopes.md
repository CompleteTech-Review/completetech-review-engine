---
'@ctr/core': patch
---

Withhold complete exact-spelling encoded scalar envelopes after recognized credential
headers before entity decoding can leave their contents as unlabelled text (#1203).
Existing passes run unchanged; the envelope is withheld afterwards, so published text
never retains anything those passes remove. A missing exact closer conservatively
withholds the bounded tail.
