# ShipReady required check reader isolation

`assessRequiredChecksFromReaders` starts the base branch rules reader and head check
inventory reader in separate promise boundaries. A synchronous exception from either
reader is therefore treated like a rejected promise and cannot keep its sibling from
running. Each fulfilled projection is deep-cloned in its own fulfillment handler, so
later mutation of nested requirements or run fields cannot change the snapshot being
assessed while the sibling is pending.

The captured projections still pass through `assessRequiredChecks` for scope matching,
check classification, and completeness. A missing, rejected, malformed, or mismatched
reader result makes the combined assessment `unknown`; successful sibling data is
retained until the combined assessment, but the public assessment does not expose a
partial result. Reader errors are not included in the assessment.

Offline tests use deferred promises to exercise both completion orders and mutate a
nested ruleset requirement or run conclusion while the other reader remains pending.
They also cover synchronous throws from either reader, unknown conclusions, and
sanitized rejected-reader output. These tests verify the local reader composition only;
they do not call GitHub Checks or Rulesets APIs, establish live authorization, or prove
production API availability.
