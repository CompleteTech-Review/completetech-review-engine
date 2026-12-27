---
'@ctr/web': minor
---

Add a JSON workflow draft editor with validation diagnostics and preview. Preserve drafts through snapshot expiry and cross-tab access refreshes for the same verified session and clear the dashboard when validation reveals a revoked session. Ignore late access refresh results so they cannot interrupt sign-out or reopen repositories in other tabs.
Recheck repository access when a delayed refresh in another tab finishes after a manual retry.
Recheck access in both tabs after overlapping refreshes, including when a tab misses the start. Resume automatic checks if a peer closes without finishing.
Keep simultaneous refresh requests active, recheck delayed writes after logout retries, and hide cached access across tabs until a successful refresh after a network error.
Keep repositories hidden when an older refresh succeeds after a network failure or its start was missed during recovery.
Require a verified refresh that started after all known failures and sign-out requests before restoring cached repository access across tabs.
Persist opaque outstanding failure IDs across dashboard reloads and newly opened tabs until retired by a verified refresh or sign-out, and treat hiding a tab during the initial refresh session check as cancelled without recording a failure.
