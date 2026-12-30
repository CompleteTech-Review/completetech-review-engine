# Planning reconciler acknowledgment exhaustion

The planning reconciler intake accepts only the exact `enqueued` and `duplicate`
results from its enqueue-once port. Any other runtime response is an unconfirmed
enqueue, so intake handles it like a thrown port error: retry with the original
verified bytes and scoped `(appIdentity, deliveryId)` identity, up to the supplied
attempt limit, then return `dead-letter`. A duplicate is reported only after the
port explicitly confirms that the scoped identity was already committed.

Signature verification remains before every enqueue attempt. A refused signature
does not call the port or write an intent or terminal record. The local SQLite
outbox path exercises malformed responses, including an invalid response after a
committed insert followed by a confirmed duplicate, and ensures exhausted delivery
records remain unique across repeated intake and database reopen.

This changes only the internal intake adapter. It adds no production route or
automatic dead-letter replay. The SQLite tests establish local behavior only;
production queue acknowledgment semantics and delivery remain unverified.
