---
'@ctr/db': minor
---

Add optional, retained base configuration provenance and review-run binding, preserving legacy NULLs. Binding requires a validated capture document with matching tenant, repository and base SHA, plus the recorded admission base branch. The branch is retained beside the capture hash, not covered by it. Runtime fetching and enforcement are separate work. Schema work: #1155/#1157; test and documentation hardening: #1158; future consumer integration: #346.
