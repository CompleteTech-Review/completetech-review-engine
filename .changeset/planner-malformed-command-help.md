---
'@ctr/db': patch
'@ctr/planner': patch
---

Route malformed reserved planner commands with missing argument spaces or
punctuation to sanitized fixed help while preserving unrelated slash commands
and Markdown examples.
