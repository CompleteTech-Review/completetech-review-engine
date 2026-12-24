---
'@ctr/planner': patch
---

Separate the command handler from process startup so setup tests can exercise the same argument parsing and output in isolation without resetting the module graph.
