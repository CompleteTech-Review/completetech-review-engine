# Review retry authority window

The retry authority window suite feeds `planReviewRetry` synthetic observations,
time points and permission facts for both a new review and a deliberate update.
Each schedule starts with confirmed absence and a future Retry-After deadline. At
the first deadline, withdrawn authority fails closed and contributes no eligible
dispatch. With authority renewed, a later supplied Retry-After deadline still
defers; at that deadline the planner permits exactly one dispatch decision using
the captured review key and write key. The update decision also keeps its original
target review ID and distinct current write key.

Pending observations request reconciliation, unknown observations defer, and
confirmed acceptance returns a receipt while authority is absent. Replaying the
completed receipt after authority returns also returns the receipt without
dispatch. These outcomes keep receipt recovery independent from authorization to
send a new write.

This evidence uses only injected facts and exercises the pure planner. It makes no
transport, storage or reconciliation calls and does not establish live permission
checks, durable receipt handling, scheduling behavior or concurrency guarantees.
