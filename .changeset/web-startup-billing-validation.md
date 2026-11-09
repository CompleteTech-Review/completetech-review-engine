---
'@ctr/web': patch
---

The web app validates `BILLING_MODE` before it starts, in the local `dev` and `start` scripts and in the standalone container. An unrecognized value now exits the process before it listens, instead of starting and returning HTTP 500 for every page. Unset, blank and each supported mode start as before, from the same build.
