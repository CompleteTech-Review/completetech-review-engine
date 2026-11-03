---
'@ctr/core': patch
---

Preserve text after a real quoted-string boundary in malformed no-comma JSON. A
whitespace-separated key-like continuation is no longer mistaken for an inner quote,
while an immediately adjacent key-like token still keeps an unclosed credential value
failing closed.
