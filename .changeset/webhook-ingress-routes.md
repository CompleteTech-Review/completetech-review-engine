---
'@ctr/api': minor
---

Add the bounded webhook ingress routes `POST /github/webhooks/review` and
`POST /github/webhooks/planner`. Unknown apps return 404, and bodies over 25,000,000
bytes return 413, with or without a `Content-Length`. Valid requests return 503 until
signature verification and durable acceptance are installed; no delivery is accepted,
stored or acknowledged yet.
