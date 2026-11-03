---
'@ctr/db': patch
---

Add tenant-scoped `workflow_templates`, `workflow_versions` and `workflow_stages`. Versions
and stages are immutable from insert, with version pins, content hashes, per-version stage
key/ordinal uniqueness, JSON object checks, and the full §14 node-type allowlist.
