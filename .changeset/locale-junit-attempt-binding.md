---
'@ctr/review': patch
---

Add a private offline adapter (`assessLocaleJunitEvidence`) that binds
normalized Playwright JUnit cases to the existing LocaleGuard rerun assessment
using explicit case-index links, strict scope/target validation, and
independently confirmed failure reproductions. Public exports, XML parsing,
upload routes, browser execution, and package dependencies are unchanged.
