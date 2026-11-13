---
'@ctr/evaluation': minor
'@ctr/db': patch
'@ctr/review': patch
'@ctr/worker': patch
---

Add a bounded synthetic evaluation CLI with tenant-scoped immutable scored evidence,
explicit failure states, and reusable owned mock-stage execution. Live provider
quality and private corpus redistribution remain outside this contract.

Anchor corpus admission and executable provenance reads to Linux descriptors so
concurrent pathname replacement cannot redirect a checked read through a symlink.
Bound executable reads before allocation and refuse nonregular files without waiting.
