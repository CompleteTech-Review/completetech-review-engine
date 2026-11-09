---
'@ctr/config': minor
'@ctr/web': minor
---

Show a visible, labelled test-mode banner when `BILLING_MODE` is `disabled`, and read
the billing mode per request in the web app so a changed value is honoured without a
rebuild. Unrecognized `BILLING_MODE` values are now rejected instead of ignored.
