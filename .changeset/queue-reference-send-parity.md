---
'@ctr/queue': patch
---

Capture queue reference `version` and `id` once in `encodeReference`, require primitive `version === 1` and string `id` matching the identifier pattern before serializing, and reject invalid inputs before `QueueClient.send` calls the transport.
