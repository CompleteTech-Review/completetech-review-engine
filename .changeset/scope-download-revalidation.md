---
'@ctr/api': patch
---

Add an authorized scope Markdown download wrapper that checks current repository permission and exact approval before reading, then rechecks access and identical draft approval before returning rendered content.
