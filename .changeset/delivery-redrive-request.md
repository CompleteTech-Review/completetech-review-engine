---
'@ctr/github-app': patch
---

Add an unexported offline REST request sender (`createDeliveryRedriveSenderInternal`) for `POST /app/hook/deliveries/{delivery_id}/attempts` with injected authorization and transport, input validation, manual redirects, bounded waits, and fail-closed `unavailable` mapping.
