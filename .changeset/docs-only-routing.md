---
'@ctr/core': minor
---

Apply a docs-only routing default: documentation-only changes skip a mandatory
`security-reviewer` evaluation and record `docs-only change` on the routing decision,
while a policy `mandatoryAgents` entry can force the review. Expose `isDocsOnlyChange`,
`applyDocsOnlySecuritySkip`, the docs-only path patterns and a configurable security-agent
key.
