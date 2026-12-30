# Payment grace notification outbox

`evaluatePaymentGraceWithOutbox` connects the existing pure grace calculation to an
injected transactional queue. A verified episode detector owns episode creation. The
outbox transaction rereads that exact account and episode, including the original
failure time, its duration snapshot and any verified recovery observation. The caller
does not select a new duration during a retry, so expiry remains anchored to the
episode's original values.

Within the same transaction, the evaluator reads notification keys scoped to that
account and episode, calculates the existing decision, and inserts the billing-owner
intent if the key is absent. The queue must enforce key uniqueness and commit the
episode read, key read and intent insert atomically. Concurrent evaluators therefore
produce one intent. A rollback leaves no intent; if commit succeeds but its
acknowledgement is lost, retry observes the committed key and does not enqueue again.

The stored intent contains only its kind, deduplication key, billing account ID and
episode ID. Enqueueing and notification delivery are separate operations. A later
delivery worker must independently authorize access to the billing owner and resolve
the reference; this module sends no message and changes no runtime access. Read-only
history remains available as represented by the calculation, and neither expiry nor
recovery elevates prior access.

The serialized in-memory fake tests racing evaluators, failed commit, lost
acknowledgement and retry after recovery. These tests establish the adapter contract
offline; they do not demonstrate a production queue, authorized delivery, a live
payment signal, duration selection or runtime access enforcement.
