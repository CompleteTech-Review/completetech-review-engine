---
'@ctr/core': patch
'@ctr/review': patch
---

Reject a structured output request whose `name` is missing, empty or not a string as
`invalid_request`, before the schema is compiled, a fixture is looked up or a responder
runs. Valid names are unchanged, and their prompt-fixture identities stay the same. A
fixture set can no longer be built with an empty name. This is a partial offline contract
slice for #320, not full live adapter conformance.
