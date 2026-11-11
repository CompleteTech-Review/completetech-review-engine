---
'@ctr/core': patch
'@ctr/review': patch
---

Reject a structured output request whose `name` is missing, empty or not a string as
`invalid_request`, before the schema is compiled, a fixture is looked up or a responder
runs. A `null` structured output, which used to fail with a raw `TypeError`, is now
`invalid_request` as well. The name is read once, so the name that is checked is the name
that is keyed and sent. Valid names are unchanged, and their prompt-fixture identities stay
the same. A fixture set can no longer be built with an empty name. A mock `respond` hook now
receives the validated structured output (name and compiled schema) rather than the
caller's object. This is a partial offline contract slice for #320, not full live adapter
conformance.
