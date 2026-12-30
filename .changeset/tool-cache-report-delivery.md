---
'@ctr/evidence': minor
---

Add an internal offline `deliverToolCacheReport` adapter that captures an immutable `createToolCacheReport` snapshot for a trusted catalog and passes it to an injected asynchronous sink. Invalid catalog input fails before invoking the sink, and sink rejections or throws return a failed delivery result without exposing exception text or affecting cached results.
