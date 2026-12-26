---
'@ctr/github-app': minor
---

Append check annotations in bounded batches through the installation write queue, guarding overlapping writes and validating snapshots of repository-relative paths and messages. Require each successful response to acknowledge the cumulative annotation count before sending another batch. Ordinary updates can still queue together. An update that needs a fresh token can reach GitHub after a later update.
