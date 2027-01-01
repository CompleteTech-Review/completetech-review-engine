---
'@ctr/review': patch
---

Sort SignalWatch comparison series label names with exact code-unit ordering instead of `localeCompare`, and index verified series keys per comparison to avoid repeated sorting and scanning.
