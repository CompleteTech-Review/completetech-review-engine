---
'@ctr/config': minor
'@ctr/web': minor
---

Show a visible, labelled test-mode banner when `BILLING_MODE` is `disabled`, and read
the billing mode per request in the web app so a changed value is honoured without a
rebuild. An unrecognized `BILLING_MODE` value now returns an error for each request instead of being ignored.
