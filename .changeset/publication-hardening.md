---
'@ctr/core': patch
'@ctr/db': patch
---

Harden the publication/override schema: overrides must reference an audit event,
review checks may carry a conclusion only when completed, and publication bodies and
payloads have explicit size bounds. Decision ordering now uses a locale-independent
codepoint comparator, with codepoint and abstain-only vote-summary regressions.
