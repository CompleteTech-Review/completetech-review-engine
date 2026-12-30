---
'@ctr/evidence': patch
---

Add an internal offline Helm StatefulSet governing Service link checker bound to `helm-render-inventory` conventions, distinguishing chart-owned missing services, external references, non-headless services, duplicate identities, absent namespaces, and incomplete renders with `static_tool` evidence.
