---
'@ctr/github-app': minor
---

Add a per-installation GitHub write queue paced by token buckets sized to GitHub's
documented secondary rate limits. Writes, including check-run creates and updates, are
dispatched serially, one second apart, at most 80 in any minute and 500 in any hour.
