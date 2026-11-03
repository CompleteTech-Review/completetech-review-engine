---
'@ctr/core': minor
'@ctr/review': patch
---

Add a conservative publication sanitizer for finding-derived text: redact common
credentials (including prefixed env-var assignments, database URLs and private-key
blocks), remove external URLs, neutralize mentions, strip control/bidi characters, escape
HTML/Markdown and bound the result. The publisher now sanitizes review tables, inline
comments, repository, agent and policy text. Add direct DB tests for the publication
body/payload bounds (including exact-bound acceptance) and a policy test rejecting the
retired `tool_verified` level.
