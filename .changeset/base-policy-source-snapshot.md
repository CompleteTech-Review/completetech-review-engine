---
'@ctr/worker': patch
---

Snapshot `InstallationBinding` and `BaseConfigSource` fields once inside
`resolveBasePolicy` so validation, Git blob verification, YAML parsing, policy
resolution, and returned provenance always describe the same verified observation.
