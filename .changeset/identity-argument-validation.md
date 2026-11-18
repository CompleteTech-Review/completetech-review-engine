---
'@ctr/api': patch
---

Validate identity service launch arguments before loading runtime dependencies. Invalid
arguments retain the fixed failure response without initializing services or exposing
their contents.
